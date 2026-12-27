"""Arena LAN enrollment. Run only on the NUC. Requires Python 3.9+, OpenSSL and systemd."""
import argparse
from contextlib import contextmanager
import fcntl
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import re
import shutil
import socket
import ssl
import stat
import subprocess
import sys
import tempfile
import time

TLS = Path('/etc/arena-tls')
DROP = Path('/etc/systemd/system/arena-agent.service.d')
SERVICE = 'arena-agent.service'
UNIT = DROP.parent / SERVICE
CONFIG = Path('/etc/arena-agent/config.json')
BIN = Path('/usr/local/bin/arena-agent')
PORT = 17904
NETWORKS = tuple(map(ipaddress.ip_network, (
    '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '100.64.0.0/10', 'fc00::/7',
)))
LIMIT = 16384


def require(condition, message):
    if not condition:
        raise ValueError(message)


def address(value):
    require(isinstance(value, str) and '%' not in value, '请填写单个局域网 IP')
    ip = ipaddress.ip_address(value)
    require(str(ip) == value and any(ip in network for network in NETWORKS),
            '请使用规范的私网、共享地址或 IPv6 ULA 地址')
    return ip


def run(*args, umask=-1):
    return subprocess.run([str(a) for a in args], stdin=subprocess.DEVNULL,
                          stdout=subprocess.PIPE, check=True, timeout=45, umask=umask).stdout


def regular(path, *, private=False):
    info = path.lstat()
    require(stat.S_ISREG(info.st_mode), '文件必须为普通文件，不能使用链接')
    if private:
        require(info.st_uid == os.geteuid() and not info.st_mode & 0o077, '密钥必须由 root 独占')


def secure_directory(path, mode):
    path.mkdir(mode=mode, exist_ok=True)
    info = path.lstat()
    require(stat.S_ISDIR(info.st_mode) and info.st_uid == os.geteuid() and not info.st_mode & ~mode & 0o777,
            '请核对目录属主和权限 '+str(path))


def read_small(path):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as stream:
        info = os.fstat(fd)
        require(stat.S_ISREG(info.st_mode) and 0 < info.st_size <= LIMIT, '请使用小于 16 KiB 的普通文件')
        data = stream.read(LIMIT + 1)
        require(len(data) <= LIMIT, '文件过大')
        return data


def write_file(path, data, mode=0o600):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as out:
        temp = Path(out.name)
        try:
            out.write(data)
            out.flush()
            os.fchmod(out.fileno(), mode)
            os.fsync(out.fileno())
            os.replace(temp, path)
        finally:
            temp.unlink(missing_ok=True)


def pending(ip):
    return TLS / ('request-'+str(ip)+'.pem')


def request(ip):
    path = pending(ip)
    if not os.path.lexists(path):
        with tempfile.TemporaryDirectory(dir=TLS) as stage:
            key = Path(stage) / 'key.pem'
            run('openssl', 'genpkey', '-algorithm', 'EC', '-pkeyopt', 'ec_paramgen_curve:P-256', '-out', key)
            key.chmod(0o600)
            os.link(key, path)
    regular(path, private=True)
    # Reprinting a lost CSR never replaces the active or pending private key.
    return run('openssl', 'req', '-new', '-sha256', '-key', path, '-subj', '/O=GKD Arena NUC',
               '-addext', 'subjectAltName=IP:'+str(ip))


def unique_fields(items):
    require(len(items) == len(dict(items)), '接入文件含有重复字段')
    return dict(items)


def profile(path):
    data = json.loads(read_small(path), object_pairs_hook=unique_fields)
    require(type(data) is dict and set(data) == {'schema', 'host', 'port', 'root', 'certificate'} and
            type(data['schema']) is int and data['schema'] == 1 and type(data['port']) is int
            and data['port'] == PORT, '请选择网页导出的 .arena-nuc.json')
    address(data['host'])
    for key in ('root', 'certificate'):
        value = data[key]
        require(isinstance(value, str) and re.fullmatch(
            r'-----BEGIN CERTIFICATE-----\r?\n[A-Za-z0-9+/=\r\n]+\r?\n-----END CERTIFICATE-----\s*', value),
            '只允许两张公开证书，请勿传入密钥')
    return data


def digest(data):
    return hashlib.sha256(ssl.PEM_cert_to_DER_cert(data['root'].strip())).hexdigest().upper()


def display_digest(data):
    value = digest(data)
    return ':'.join(value[i:i+2] for i in range(0, len(value), 2))


def validate(data, fingerprint, folder):
    ip = address(data['host'])
    require(digest(data) == fingerprint, '根证书指纹不同，请从签发页面重新获取命令和文件')
    key = pending(ip)
    require(key.exists(), '没有找到对应的请求，请在原来生成请求的 NUC 上执行')
    regular(key, private=True)
    cert, root = folder/'cert.pem', folder/'root.pem'
    cert.write_text(data['certificate'], encoding='ascii')
    root.write_text(data['root'], encoding='ascii')
    run('openssl', 'verify', '-x509_strict', '-check_ss_sig', '-purpose', 'sslserver',
        '-verify_ip', ip, '-trusted', root, cert)
    names = run('openssl', 'x509', '-in', cert, '-noout', '-ext', 'subjectAltName').decode().splitlines()
    require(len(names) == 2 and names[0].strip() == 'X509v3 Subject Alternative Name: critical'
            and names[1].strip().startswith('IP Address:')
            and ipaddress.ip_address(names[1].strip()[len('IP Address:'):]) == ip, '证书必须只包含指定 IP')
    # SSL checks the key pair locally. No key material is printed or uploaded.
    ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER).load_cert_chain(cert, key, password='')
    return key, cert


def lan_config(clients):
    sources = ''.join(' '+str(ip)+'/'+str(ip.max_prefixlen) for ip in clients)
    return ('[Service]\nIPAddressDeny=any\nIPAddressAllow=localhost'+sources+'\n').encode()


def clients():
    raw = read_small(DROP/'lan.conf')
    lines = raw.decode('ascii').splitlines()
    require(len(lines) == 3, '检测到自定义访问规则，请由管理员手动调整')
    values = [address(item.split('/')[0]) for item in lines[2].split()[1:]]
    require(len(set(values)) == len(values) and raw == lan_config(values),
            '仅能修改本工具管理的单地址列表，已保留自定义规则')
    return values


def check_filters(transient=False):
    # Some systemd builds silently ignore IPAddressDeny. Verify ingress and
    # egress support before the first listen, then on the live service itself.
    tool = shutil.which('bpftool')
    require(tool, '需要 bpftool 检查 systemd 网络隔离。请先在 NUC 安装对应内核的 bpftool')
    unit = 'arena-lan-check-'+str(os.getpid())+'.service' if transient else SERVICE
    prefix = ['systemd-run', '--quiet', '--wait', '--pipe', '--collect',
              '--unit='+unit, '--property=IPAddressDeny=any', '--property=IPAddressAllow=localhost'] if transient else []
    group = '/sys/fs/cgroup/system.slice/'+unit
    hooks = json.loads(run(*prefix, tool, '-j', 'cgroup', 'show', group))
    types = {hook['attach_type'].split('_')[-1] for hook in hooks}
    require({'ingress', 'egress'} <= types, '未确认 systemd 双向 IP 过滤，请先配置网络隔离')


def systemctl(*args):
    return run('systemctl', *args)


def check_service():
    systemctl('is-active', '--quiet', SERVICE)
    check_filters()


def check_address(host):
    ip = address(host)
    # Binding without listening checks the NUC owns this address. No remote
    # endpoint is contacted and DHCP changes cannot silently misdirect setup.
    with socket.socket(socket.AF_INET6 if ip.version == 6 else socket.AF_INET) as probe:
        try:
            probe.bind((str(ip), 0))
        except OSError as error:
            raise ValueError('NUC 网卡没有这个 IP，请先检查地址或重新申请证书') from error


def check_tls(data):
    context = ssl.create_default_context(cadata=data['root'])
    expected = ssl.PEM_cert_to_DER_cert(data['certificate'].strip())
    for attempt in range(20):
        try:
            with socket.create_connection(('127.0.0.1', PORT), timeout=2) as sock:
                with context.wrap_socket(sock, server_hostname=data['host']) as tls:
                    require(tls.getpeercert(binary_form=True) == expected, '本机服务返回的证书与签发结果不同')
            check_service()
            return
        except ConnectionRefusedError:
            if attempt == 19:
                raise
            time.sleep(.15)


def load_credentials():
    return ('[Service]\nLoadCredential=cert.pem:'+str(TLS/'cert.pem')+
            '\nLoadCredential=key.pem:'+str(TLS/'key.pem')+'\n').encode()


def known_installation():
    require(read_small(DROP/'tls.conf') == load_credentials(), '当前服务使用自定义 TLS 路径，请由管理员手动维护')
    cfg = json.loads(read_small(CONFIG))
    base = '/run/credentials/'+SERVICE+'/'
    require(cfg.get('listen') == ':'+str(PORT) and cfg.get('behindTLS') is False
            and cfg.get('certificate') == base+'cert.pem' and cfg.get('privateKey') == base+'key.pem',
            '请保留现有的自定义监听和 TLS 配置')
    regular(TLS/'key.pem', private=True)
    regular(TLS/'cert.pem')
    check_service()


@contextmanager
def restore_on_error(paths, rollback):
    # Preserve keys by hard link in a root-only temporary directory on the
    # same filesystem. Never serialize private keys into a profile or log.
    with tempfile.TemporaryDirectory(dir=paths[0].parent) as tmp:
        copies = {}
        for path in paths:
            if os.path.lexists(path):
                regular(path)
                copies[path] = Path(tmp)/path.name
                os.link(path, copies[path])
        try:
            yield
        except BaseException:
            for path in paths:
                if path in copies:
                    os.replace(copies[path], path)
                else:
                    path.unlink(missing_ok=True)
            rollback()
            raise


def reload_service():
    systemctl('daemon-reload')
    systemctl('restart', SERVICE)
    check_service()


def change_client(action, client):
    known_installation()
    values = clients()
    if (client in values) == (action == 'allow'):
        return
    if action == 'allow':
        values.append(client)
    else:
        values.remove(client)
    check_filters(transient=True)
    path = DROP/'lan.conf'
    with restore_on_error([path], reload_service):
        write_file(path, lan_config(values), 0o644)
        reload_service()


def install(args):
    installer = Path.cwd()/'install.py'
    regular(installer)
    command = [sys.executable, '-I', installer, '--user', args.user, '--tls', TLS/'cert.pem', TLS/'key.pem']
    for origin in getattr(args, 'origins', ()):
        command.extend(['--origin', origin])
    run(*command, '--check')
    write_file(DROP/'lan.conf', lan_config([args.client]), 0o644)
    # install.py creates the config directory for the unprivileged service.
    # TLS material stays protected by its own 0700 parent.
    run(*command, umask=0o022)


def activate(args):
    data = profile(args.file)
    first = args.action == 'install'
    pair = [TLS/'key.pem', TLS/'cert.pem', TLS/'public.json']
    created = [UNIT, CONFIG, BIN, DROP/'tls.conf', DROP/'lan.conf']
    if first:
        require(str(args.client) != data['host'], '调试电脑与 NUC 不能使用同一 IP')
        require(not any(os.path.lexists(path) for path in pair+created)
                and (not DROP.exists() or not any(DROP.iterdir())), '已有安装或配置，未覆盖。请使用换证流程')
    else:
        known_installation()
    with tempfile.TemporaryDirectory(dir=TLS) as tmp:
        check_address(data['host'])
        key, cert = validate(data, args.fingerprint, Path(tmp))
        check_filters(transient=True)
        if first:
            secure_directory(DROP, 0o755)

        def rollback():
            if not first:
                reload_service()
                return
            if UNIT.exists():
                systemctl('disable', '--now', SERVICE)
            for path in created:
                path.unlink(missing_ok=True)
            systemctl('daemon-reload')

        with restore_on_error(pair, rollback):
            new_key = Path(tmp)/'new.pem'
            os.link(key, new_key)
            os.replace(new_key, pair[0])
            os.replace(cert, pair[1])
            write_file(pair[2], (json.dumps(data, indent=2)+'\n').encode())
            if first:
                install(args)
            else:
                systemctl('restart', SERVICE)
            check_tls(data)
        key.unlink()
    print('已启用', data['host'], '端口', PORT, '根证书 SHA-256', display_digest(data))


def arguments():
    parser = argparse.ArgumentParser(description='Arena NUC 局域网证书与访问管理')
    actions = parser.add_subparsers(dest='action', required=True)
    actions.add_parser('request', help='生成或重印请求，不修改当前服务').add_argument('host', type=address)
    for action in ('install', 'renew'):
        sub = actions.add_parser(action, help='首次安装' if action == 'install' else '更换证书并重启')
        sub.add_argument('file', type=Path)
        sub.add_argument('--fingerprint', required=True, help='签发页给出的根证书 SHA-256')
        if action == 'install':
            sub.add_argument('--client', type=address, required=True)
            sub.add_argument('--user', required=True)
    for action in ('allow', 'revoke'):
        actions.add_parser(action, help='增删一台调试电脑的 IP 并重启服务').add_argument('client', type=address)
    actions.add_parser('export', help='导出已安装的公开接入文件')
    return parser.parse_args()


@contextmanager
def maintenance():
    require(os.geteuid() == 0, '请在 NUC 上通过 sudo 运行')
    os.umask(0o077)
    secure_directory(TLS, 0o700)
    fd = os.open(TLS, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield
    finally:
        os.close(fd)


def installed_profile(record=None):
    data = profile(record or TLS/'public.json')
    expected = ssl.PEM_cert_to_DER_cert(data['certificate'].strip())
    require(expected == ssl.PEM_cert_to_DER_cert(read_small(TLS/'cert.pem').decode('ascii').strip()),
            '服务证书已更改，请向签发人索取新版接入文件')
    return data


def main():
    args = arguments()
    with maintenance():
        if args.action == 'request':
            sys.stdout.buffer.write(request(args.host))
        elif args.action in ('allow', 'revoke'):
            change_client(args.action, args.client)
            print('允许的来源 IP', 'localhost', *clients())
        elif args.action == 'export':
            data = installed_profile()
            print('根证书 SHA-256', display_digest(data), file=sys.stderr)
            print(json.dumps(data, indent=2))
        else:
            activate(args)


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, KeyError, subprocess.SubprocessError) as error:
        sys.exit('未完成，请检查 NUC 服务状态和配置。'+str(error))
