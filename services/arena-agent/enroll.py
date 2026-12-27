"""One-shot zipapp entry point. Runs on the NUC, never in the web service."""
import argparse
import base64
import contextlib
import hashlib
import io
import json
import os
from pathlib import Path
import platform
import pwd
import re
import secrets
import ssl
import subprocess
import sys
import tarfile
import tempfile
from types import SimpleNamespace
from urllib.parse import urlsplit
import zipfile

import lan

LIMIT = 24 << 20
SITE = 'https://arena.xiayh.com.cn'
FILES = {'arena-agent', 'install.py', 'install.sh', 'arena-agent.service', 'example.json', 'README.md'}
MODES = {'install': '首次安装', 'renew': '换证并重启 Agent', 'allow': '放行这台调试电脑'}


def validate_origin(origin):
    url = urlsplit(origin)
    lan.require(url.hostname and not url.username and not url.password and not url.path and not url.query
                and not url.fragment and re.fullmatch(r'[a-z0-9.:\[\]-]+', url.netloc)
                and origin == url.scheme+'://'+url.netloc and url.port != 0
                and (url.scheme == 'https' or (url.scheme == 'http' and
                     url.hostname in {'localhost', '127.0.0.1', '::1'})), '请核对 Arena 网页来源')
    return origin


def detect_client(session, host):
    parts = session.split()
    lan.require(len(parts) == 4 and parts[1].isdigit() and 0 < int(parts[1]) <= 65535 and parts[3] == '22',
                '请通过直连 SSH 执行，或在车端显式指定 --client')
    lan.require(lan.address(parts[2]) == host, 'SSH 目标 IP 与申请地址不同，请检查是否有跳板或代理')
    return lan.address(parts[0])


def options(settings, args):
    host = lan.address(settings['host'])
    user = settings['user']
    action = settings['action']
    lan.require(action in MODES and re.fullmatch(r'[a-zA-Z_][a-zA-Z0-9_.-]{0,62}', user)
                and pwd.getpwnam(user).pw_uid != 0, '请指定现有普通 SSH 账号')
    lan.require(os.environ.get('SUDO_USER', user) == user, '请使用所填普通账号运行 sudo')
    client = args.client or detect_client(args.session, host)
    lan.require(client != host, '调试电脑与 NUC 地址不能相同')
    origin = validate_origin(settings['origin'])
    extra = [origin] if origin != SITE and settings['allowOrigin'] is True and action == 'install' else []
    return SimpleNamespace(host=host, user=user, client=client, action=action, origins=[SITE, *extra],
                           origin=origin, constraints=settings['constraints'])


def extract(payload, metadata, folder):
    arch = {'x86_64': 'amd64', 'aarch64': 'arm64'}.get(platform.machine())
    lan.require(arch and arch == metadata['arch'], '安装包架构与 NUC 不符，请重新选择架构')
    lan.require(len(payload) == metadata['size'] <= LIMIT and hashlib.sha256(payload).hexdigest() == metadata['sha256'],
                '安装包校验失败，请重新下载')
    prefix = 'arena-agent-linux-'+arch
    remaining = FILES.copy()
    with tarfile.open(fileobj=io.BytesIO(payload), mode='r:gz') as bundle:
        for item in bundle:
            if item.isdir() and item.name == prefix:
                continue
            name = item.name[len(prefix)+1:]
            lan.require(item.isreg() and not item.issparse() and item.name.startswith(prefix+'/')
                        and name in remaining and 0 < item.size <= LIMIT, '安装包中包含意外文件')
            remaining.remove(name)
            # Never extract archive paths, ownership or permissions as root.
            dest = folder/name
            with bundle.extractfile(item) as fh:
                value = fh.read(LIMIT+1)
            lan.require(len(value) == item.size, '安装包数据不完整')
            if name == 'arena-agent':
                lan.require(hashlib.sha256(value).hexdigest() == metadata['binary'], 'Agent 程序摘要不同')
            dest.write_bytes(value)
            dest.chmod(0o700 if name == 'arena-agent' else 0o600)
    lan.require(not remaining, '缺少安装文件')


def issue(host, constraints, folder):
    """Match the exact browser profile. The CA key exists only in an anonymous Linux memory file."""
    ip = str(lan.address(str(host)))
    lan.require(re.fullmatch(r'(?:[0-9a-f]{2}:){1,128}[0-9a-f]{2}', constraints), '地址约束格式错误')
    csr, ca, leaf, cfg = [folder/name for name in ('service.csr', 'ca.crt', 'service.crt', 'openssl.cnf')]
    cfg.write_text(f"""[req]
distinguished_name = dn
[dn]
[issuer]
basicConstraints = critical,CA:true,pathlen:0
keyUsage = critical,keyCertSign,cRLSign
extendedKeyUsage = serverAuth
subjectKeyIdentifier = hash
authorityKeyIdentifier = keyid:always
nameConstraints = critical,DER:{constraints}
[service]
basicConstraints = critical,CA:false
keyUsage = critical,digitalSignature
extendedKeyUsage = serverAuth
subjectKeyIdentifier = hash
authorityKeyIdentifier = keyid:always
subjectAltName = critical,IP:{ip}
""", encoding='ascii')
    csr.write_bytes(lan.request(host))
    fd = os.memfd_create('arena-issuer', os.MFD_CLOEXEC)
    try:
        key = '/proc/self/fd/'+str(fd)

        def openssl(*args):
            subprocess.run(['openssl', *args], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                           pass_fds=(fd,), check=True, timeout=20)

        openssl('req', '-new', '-x509', '-sha256', '-days', '396', '-nodes', '-newkey', 'ec',
                '-pkeyopt', 'ec_paramgen_curve:P-256', '-keyout', key, '-out', ca,
                '-subj', '/CN=Arena NUC '+ip+' '+secrets.token_hex(4), '-config', cfg, '-extensions', 'issuer')
        openssl('x509', '-req', '-in', csr, '-sha256', '-days', '365', '-CA', ca, '-CAkey', key,
                '-set_serial', '0x'+secrets.token_hex(19), '-out', leaf, '-extfile', cfg, '-extensions', 'service')
    finally:
        os.close(fd)
    return dict(schema=1, host=ip, port=lan.PORT, root=ca.read_text('ascii'), certificate=leaf.read_text('ascii'))


def fragment(data):
    def pack(pem):
        der = ssl.PEM_cert_to_DER_cert(pem.strip())
        return base64.urlsafe_b64encode(der).decode('ascii').rstrip('=')
    return '#nuc-v1='+str(lan.address(data['host']))+'~'+pack(data['root'])+'~'+pack(data['certificate'])


def prepare(plan, bundle, settings, folder):
    lan.check_address(str(plan.host))
    if plan.action == 'install':
        lan.require(not any(os.path.lexists(p) for p in (lan.UNIT, lan.BIN, lan.CONFIG, lan.TLS/'key.pem')),
                    '已有 Agent，请选择接入已有设备或换证。未修改现有安装')
        lan.require(bundle.getinfo('agent.tar.gz').file_size <= LIMIT, '安装包过大')
        extract(bundle.read('agent.tar.gz'), settings['package'], folder)
        return None
    lan.known_installation()
    if plan.action == 'allow':
        # Older manual installs have the service pair but no public record.
        # A checked, supplied record must match the installed and live leaf.
        # Never replace anything in the vehicle TLS directory during a grant.
        saved = lan.installed_profile() if os.path.lexists(lan.TLS/'public.json') else None
        data = saved
        if 'public.json' in bundle.namelist():
            lan.require(bundle.getinfo('public.json').file_size <= lan.LIMIT, '接入文件过大')
            supplied = folder/'public.json'
            supplied.write_bytes(bundle.read('public.json'))
            data = lan.installed_profile(supplied)
            lan.require(not saved or lan.digest(saved) == lan.digest(data), '根证书已变更，请重新获取接入文件')
        lan.require(data, '旧安装缺少公开记录，请先在「接入已有设备」导入接入文件并核对指纹')
        lan.require(data['host'] == str(plan.host), '证书与这台 NUC 的地址不一致，请先安排换证')
        lan.check_tls(data)
        return data
    return None


def perform(plan, folder, existing):
    if plan.action == 'allow':
        lan.change_client('allow', plan.client)
        return existing
    data = issue(plan.host, plan.constraints, folder)
    plan.file = folder/'profile.json'
    plan.file.write_text(json.dumps(data), encoding='ascii')
    plan.fingerprint = lan.digest(data)
    previous = Path.cwd()
    try:
        os.chdir(folder)
        lan.activate(plan)
    finally:
        os.chdir(previous)
    return data


def main():
    parser = argparse.ArgumentParser(description='Arena NUC 自动接入')
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument('--session', help='SSH_CONNECTION')
    source.add_argument('--client', type=lan.address, help='调试电脑的单个局域网 IP')
    parser.add_argument('--fragment', action='store_true', help='仅返回公开的接入链接片段')
    args = parser.parse_args()
    lan.require(sys.version_info >= (3, 9) and sys.platform == 'linux', '需要 Linux NUC 和 Python 3.9+')
    with zipfile.ZipFile(sys.argv[0]) as bundle:
        settings = json.loads(bundle.read('setup.json'), object_pairs_hook=lan.unique_fields)
        plan = options(settings, args)
        with lan.maintenance(), tempfile.TemporaryDirectory(dir=lan.TLS) as tmp:
            folder = Path(tmp)
            with contextlib.redirect_stdout(sys.stderr):
                existing = prepare(plan, bundle, settings, folder)
                print('NUC', str(plan.host), '账号', plan.user, '操作', MODES[plan.action])
                if plan.action != 'renew':
                    print('放行的调试电脑 IP', str(plan.client), '请确认该地址属于你，未经过共享网关或跳板')
                if plan.action == 'install':
                    print('允许网页', *plan.origins, '程序来源', settings['package']['source'])
                else:
                    print('请确认现场已停机，重启 Agent 会断开现有会话。不会修改网页来源或账号。')
                lan.require(input('确认执行？[y/N] ').strip().lower() == 'y', '已取消')
                data = perform(plan, folder, existing)
                print('请在浏览器中核对根证书 SHA-256', lan.display_digest(data))
            if args.fragment:
                print(fragment(data))
            else:
                print('打开接入链接', plan.origin+'/devices?type=nuc'+fragment(data))


if __name__ == '__main__':
    try:
        main()
    except (EOFError, OSError, ValueError, KeyError, subprocess.SubprocessError, tarfile.TarError, zipfile.BadZipFile) as error:
        sys.exit('未完成。'+str(error))
