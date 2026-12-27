"""One-time NUC installation. No SSH passwords, SSH daemon edits or CAN setup."""
import argparse
import json
import os
from pathlib import Path
import pwd
import re
import shutil
import stat
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parent
BIN = Path('/usr/local/bin/arena-agent')
UNIT = Path('/etc/systemd/system/arena-agent.service')
CONFIG = Path('/etc/arena-agent/config.json')
DROP = Path('/etc/systemd/system/arena-agent.service.d/tls.conf')
STATE = DROP.with_name('arena-updates.conf')
TLS_PORT = 17904
PROXY_PORT = 17905


def arguments():
    p = argparse.ArgumentParser(description='安装 NUC 端 Arena Agent')
    mode = p.add_mutually_exclusive_group(required=True)
    mode.add_argument('--tailscale', action='store_true', help='仅在本机回环监听，通过 Tailscale Serve 提供 WSS')
    mode.add_argument('--tls', nargs=2, metavar=('CERT', 'KEY'), type=Path, help='直接使用受信任的证书和对应私钥')
    mode.add_argument('--upgrade', action='store_true', help='更新已安装的程序和状态目录并重启，保留配置')
    p.add_argument('--user', help='允许登录 NUC 的普通 SSH 用户')
    p.add_argument('--program-public-key', type=Path, metavar='FILE',
                   help='授权 --user 管理车载程序，文件只含签发工具导出的程序公钥')
    p.add_argument('--origin', action='append', help='允许打开 Arena 的站点来源，可重复')
    p.add_argument('--ssh-port', type=int, default=22, help='NUC 本机 SSH 端口')
    p.add_argument('--buses', default='can0,can1,can2', help='以逗号分隔的总线名称，空字符串关闭采集')
    p.add_argument('--host-public-key', type=Path, default=Path('/etc/ssh/ssh_host_ed25519_key.pub'))
    p.add_argument('--check', action='store_true', help='只检查输入、程序和依赖，不安装')
    return p.parse_args()


def invoke(*args):
    subprocess.run([str(a) for a in args], check=True)


def replace_file(dest, data, mode):
    dest.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=dest.parent, delete=False) as fh:
        tmp = Path(fh.name)
        try:
            fh.write(data)
            fh.flush()
            os.fchmod(fh.fileno(), mode)
            os.replace(tmp, dest)
        finally:
            tmp.unlink(missing_ok=True)


def program_access(cfg, args):
    if args.program_public_key is None:
        return
    if not args.user or args.user not in cfg['users'] or pwd.getpwnam(args.user).pw_uid == 0:
        raise ValueError('启用车载程序管理时，--user 必须是已获准的普通 SSH 用户')
    fd = os.open(args.program_public_key, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as stream:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_size not in (64, 65):
            raise ValueError('请提供 release public 导出的程序公钥文件')
        raw = stream.read(66)
    if not re.fullmatch(rb'[0-9a-f]{64}\n?', raw) or not raw.strip().strip(b'0'):
        raise ValueError('程序公钥必须是 64 位小写十六进制文本')
    key = raw.decode('ascii').strip()
    if cfg.get('programPublicKey') and cfg['programPublicKey'] != key:
        raise ValueError('现有程序公钥不同，请由管理员单独安排密钥迁移')
    cfg['programPublicKey'] = key
    users = cfg.setdefault('programUsers', [])
    if not isinstance(users, list):
        raise ValueError('现有 programUsers 格式不正确')
    if args.user not in users:
        users.append(args.user)


def config_bytes(cfg):
    return (json.dumps(cfg, indent=2, ensure_ascii=False)+'\n').encode()


def validate(source, cfg, *, upgrade=False):
    with tempfile.TemporaryDirectory() as tmp:
        temporary = Path(tmp) / 'config.json'
        temporary.write_bytes(config_bytes(cfg))
        # Only systemd can supply LoadCredential paths on the installed unit.
        invoke(source, '--config', temporary, '--check-config' if upgrade else '--check')


def configure(args):
    cfg = json.loads((ROOT / 'example.json').read_text())
    if not args.user or not re.fullmatch(r'[a-zA-Z_][a-zA-Z0-9_.-]{0,62}', args.user):
        raise ValueError('必须指定 --user 和普通用户名')
    if pwd.getpwnam(args.user).pw_uid == 0:
        raise ValueError('请使用非 root 账号')
    cfg['users'] = [args.user]
    program_access(cfg, args)
    cfg['sshPort'] = args.ssh_port
    cfg['hostPublicKey'] = str(args.host_public_key.resolve(strict=True))
    cfg['buses'] = [v.strip() for v in args.buses.split(',') if v.strip()]
    if args.origin:
        cfg['origins'] = args.origin
    if args.tls:
        cert, key = (p.resolve(strict=True) for p in args.tls)
        for path in [cert, key]:
            if not path.is_file() or not re.fullmatch(r'/[a-zA-Z0-9_./-]+', str(path)):
                raise ValueError('请使用不含特殊字符的本机证书路径')
        cfg.update(listen=':'+str(TLS_PORT), behindTLS=False,
                   certificate=str(cert), privateKey=str(key))
    return cfg


def main():
    args = arguments()
    source = ROOT / 'arena-agent'
    if not args.check and os.geteuid():
        raise ValueError('请在 NUC 上使用 sudo 执行安装')
    if not source.is_file():
        raise ValueError('当前目录缺少 arena-agent 可执行文件，请使用对应架构的发行包')
    if not shutil.which('systemctl'):
        raise ValueError('此安装器需要 systemd')
    if args.upgrade:
        if not CONFIG.is_file() or not UNIT.is_file():
            raise ValueError('尚未安装 Agent')
        invoke(source, '--version')
        updated = None
        if args.program_public_key is not None:
            original = CONFIG.read_bytes()
            original_mode = stat.S_IMODE(CONFIG.stat().st_mode)
            updated = json.loads(original)
            program_access(updated, args)
            validate(source, updated, upgrade=True)
        if not args.check:
            # Early installations predate the unprivileged slot directory.
            # A drop-in preserves operator-edited units and TLS credentials.
            add_state = 'StateDirectory=arena-agent' not in UNIT.read_text() and not STATE.exists()
            previous = BIN.read_bytes()
            try:
                if add_state:
                    replace_file(STATE, b'[Service]\nStateDirectory=arena-agent\nStateDirectoryMode=0700\n', 0o644)
                    invoke('systemctl', 'daemon-reload')
                replace_file(BIN, source.read_bytes(), 0o755)
                if updated is not None:
                    replace_file(CONFIG, config_bytes(updated), original_mode)
                invoke('systemctl', 'restart', 'arena-agent.service')
                invoke('systemctl', 'is-active', '--quiet', 'arena-agent.service')
            except (OSError, subprocess.CalledProcessError):
                replace_file(BIN, previous, 0o755)
                if updated is not None:
                    replace_file(CONFIG, original, original_mode)
                if add_state:
                    STATE.unlink(missing_ok=True)
                    invoke('systemctl', 'daemon-reload')
                invoke('systemctl', 'restart', 'arena-agent.service')
                raise
        return
    if not args.check and any(path.exists() for path in [CONFIG, UNIT, DROP, BIN]):
        raise ValueError('已有安装或配置，请使用 --upgrade 或检查现有文件，未覆盖')
    cfg = configure(args)
    if args.tailscale and not shutil.which('tailscale'):
        raise ValueError('未找到 Tailscale。可使用 --tls 接入局域网证书')
    if cfg['buses'] and not shutil.which('candump'):
        print('提示：本机未找到 candump。监测 CAN 前请安装 can-utils。', file=sys.stderr)
    validate(source, cfg)
    if args.check:
        return
    if args.tls:
        # systemd makes only these two files available to the dynamic service user.
        drop = '[Service]\n'
        for field, name in [('certificate', 'cert.pem'), ('privateKey', 'key.pem')]:
            drop += 'LoadCredential=' + name + ':' + cfg[field] + '\n'
            cfg[field] = '/run/credentials/arena-agent.service/' + name
        replace_file(DROP, drop.encode(), 0o644)
    replace_file(BIN, source.read_bytes(), 0o755)
    replace_file(UNIT, (ROOT / 'arena-agent.service').read_bytes(), 0o644)
    replace_file(CONFIG, config_bytes(cfg), 0o644)
    invoke('systemctl', 'daemon-reload')
    invoke('systemctl', 'enable', '--now', 'arena-agent.service')
    invoke('systemctl', 'is-active', '--quiet', 'arena-agent.service')
    if args.tailscale:
        invoke('tailscale', 'serve', '--bg', '--https='+str(TLS_PORT), 'http://127.0.0.1:'+str(PROXY_PORT))
    print('Agent 已安装。请在 Arena 设备库添加 NUC，端口为', TLS_PORT)


if __name__ == '__main__':
    try:
        main()
    except (ValueError, OSError, KeyError, subprocess.CalledProcessError) as exc:
        sys.exit('安装未完成，请检查 NUC 服务状态和配置。'+str(exc))
