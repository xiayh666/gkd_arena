#!/usr/bin/env python3
"""Gracefully stop this worktree's workbench, preserving PostgreSQL data."""
import fcntl
import json
import os
from pathlib import Path
import re
import select
import signal
import subprocess
import sys
import time
import urllib.parse
import urllib.request

from start import ROOT, STATE, backend_ready, frontend_ready, listening


def api(path, method='GET'):
    request = urllib.request.Request('http://127.0.0.1:17900/api/v1/' + path, method=method)
    with urllib.request.urlopen(request, timeout=5) as response:
        return json.load(response)


def service_pid(port, directory, executable):
    if not listening(port):
        return None
    result = subprocess.run(['ss', '-H', '-ltnp', f'sport = :{port}'],
                            check=True, text=True, capture_output=True)
    pids = {int(p) for p in re.findall(r'pid=(\d+)', result.stdout)}
    if len(pids) != 1:
        raise RuntimeError(f'无法确认{port}端口进程归属，未终止该进程')
    pid = pids.pop()
    process = Path('/proc') / str(pid)
    started = process.joinpath('stat').read_text().rsplit(') ', 1)[1].split()[19]
    cwd = process.joinpath('cwd').resolve(strict=True)
    binary = os.readlink(process / 'exe').removesuffix(' (deleted)')
    if cwd != directory.resolve() or Path(binary) != executable.resolve():
        raise RuntimeError(f'{port}端口不属于当前工作树，未终止该进程')
    if process.joinpath('stat').read_text().rsplit(') ', 1)[1].split()[19] != started:
        raise RuntimeError('服务进程已变化，请重新执行关闭')
    return pid, started


def stop_scene():
    scene = api('status')['scene']
    active = scene.get('physics_running') or any(
        r.get('environment_running') or any(p['phase'] != 'stopped' for p in r['programs'])
        for r in scene['robots'])
    if not active:
        return
    print('停止场景、仿真和机器人程序…', flush=True)
    operation = api('scene/stop', 'POST')
    deadline = time.monotonic() + 45
    while time.monotonic() < deadline:
        if operation['state'] == 'completed':
            scene = api('status')['scene']
            if scene.get('physics_running') or any(
                r.get('environment_running') or any(p['phase'] != 'stopped' for p in r['programs'])
                for r in scene['robots']):
                raise RuntimeError('场景仍有运行资源，保留后端与数据库供排查')
            return
        if operation['state'] == 'failed':
            raise RuntimeError('场景停止失败，保留后端与数据库供排查')
        time.sleep(.2)
        operation = api('operations/' + urllib.parse.quote(operation['id'], safe=''))
    raise RuntimeError('场景停止超时，保留后端与数据库供排查')


def terminate(identity, port, label):
    pid, started = identity
    # Verify the preflight identity after pinning it with pidfd, before signalling.
    try:
        fd = os.pidfd_open(pid)
    except ProcessLookupError:
        if not listening(port):
            return
        raise RuntimeError(f'{label}进程已变化，请重新执行关闭') from None
    try:
        stat = Path('/proc') / str(pid) / 'stat'
        if not stat.exists():
            if not listening(port):
                return
            raise RuntimeError(f'{label}进程已变化，请重新执行关闭')
        if stat.read_text().rsplit(') ', 1)[1].split()[19] != started:
            raise RuntimeError(f'{label}进程已变化，未发送信号')
        print(f'关闭{label}…', flush=True)
        signal.pidfd_send_signal(fd, signal.SIGTERM)
        if not select.select([fd], [], [], 30)[0]:
            raise RuntimeError(f'{label}未在30秒内退出，未强制杀进程，数据库保留运行')
    finally:
        os.close(fd)
    if listening(port):
        raise RuntimeError(f'{port}端口仍有服务，停止后续关闭操作')


def main():
    if len(sys.argv) > 1:
        if sys.argv[1:] in (['--help'], ['-h']):
            print('用法：./stop.sh 或 ./arena down\n正常停止场景、前后端和本地数据库，保留数据。重复执行可用。')
            return
        raise RuntimeError('不支持的参数；使用 ./stop.sh --help 查看用法')
    STATE.mkdir(parents=True, exist_ok=True)
    with (STATE / 'start.lock').open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise RuntimeError('已有启动或关闭任务正在执行，请稍候再试') from None
        # Validate both services before changing either; never signal another worktree.
        import shutil
        node = shutil.which('node')
        backend = service_pid(17900, ROOT, ROOT / 'target/debug/arena-runtime')
        if listening(15173) and not node:
            raise RuntimeError('缺少node，无法核对前端进程归属')
        frontend = service_pid(15173, ROOT / 'frontend', Path(node or '/nonexistent/node'))
        if frontend and not frontend_ready():
            raise RuntimeError('15173端口不是已就绪的Arena前端，未终止该进程')
        if backend:
            if backend_ready():
                stop_scene()
            terminate(backend, 17900, '后端')
        else:
            print('后端已关闭。', flush=True)
        if frontend:
            terminate(frontend, 15173, '前端')
        else:
            print('前端已关闭。', flush=True)
        print('关闭 PostgreSQL…', flush=True)
        subprocess.run([sys.executable, 'tools/database/local.py', 'stop'], cwd=ROOT, check=True)
        print('\nArena 已关闭，数据库和项目文件均保留。', flush=True)


if __name__ == '__main__':
    try:
        main()
    except KeyboardInterrupt:
        print('\n关闭已取消；可再次执行 ./stop.sh。', file=sys.stderr)
        sys.exit(130)
    except (RuntimeError, OSError, ValueError, subprocess.CalledProcessError) as error:
        print(f'关闭失败：{error}', file=sys.stderr)
        sys.exit(1)
