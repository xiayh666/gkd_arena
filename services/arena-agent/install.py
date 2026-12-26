"""One-time NUC installation. No SSH passwords, SSH daemon edits or CAN setup."""
import argparse
import json
import os
from pathlib import Path
import pwd
import re
import shutil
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


def configure(args):
    cfg = json.loads((ROOT / 'example.json').read_text())
    if not args.user or not re.fullmatch(r'[a-zA-Z_][a-zA-Z0-9_.-]{0,62}', args.user):
        raise ValueError('必须指定 --user 和普通用户名')
    if pwd.getpwnam(args.user).pw_uid == 0:
        raise ValueError('请使用非 root 账号')
    cfg['users'] = [args.user]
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
                invoke('systemctl', 'restart', 'arena-agent.service')
                invoke('systemctl', 'is-active', '--quiet', 'arena-agent.service')
            except (OSError, subprocess.CalledProcessError):
                replace_file(BIN, previous, 0o755)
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
    with tempfile.TemporaryDirectory() as tmp:
        temporary = Path(tmp) / 'config.json'
        temporary.write_text(json.dumps(cfg))
        invoke(source, '--config', temporary, '--check')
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
    replace_file(CONFIG, (json.dumps(cfg, indent=2, ensure_ascii=False)+'\n').encode(), 0o644)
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
