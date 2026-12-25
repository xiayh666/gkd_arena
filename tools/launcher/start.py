#!/usr/bin/env python3
"""Start the local workbench once; existing services and scene state are preserved."""
import fcntl
import json
import os
from pathlib import Path
import shutil
import signal
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request

ROOT = Path(__file__).resolve().parents[2]
STATE = ROOT / '.local/launcher'
URL = 'http://127.0.0.1:15173'


def listening(port):
    try:
        with socket.create_connection(('127.0.0.1', port), timeout=1):
            return True
    except OSError:
        return False


def backend_ready():
    try:
        with urllib.request.urlopen('http://127.0.0.1:17900/api/v1/health', timeout=2) as response:
            value = json.load(response)
        return value.get('service') == 'arena-runtime' and value.get('status') == 'ok'
    except (OSError, ValueError, AttributeError):
        return False


def frontend_ready():
    try:
        with urllib.request.urlopen(URL, timeout=2) as response:
            html = response.read(256 * 1024).decode('utf-8')
        return '<title>GKD Arena</title>' in html and '/@vite/client' in html and '/src/main.tsx' in html
    except (OSError, UnicodeError):
        return False


def run(command, cwd=ROOT):
    subprocess.run(command, cwd=cwd, check=True)


def launch(command, log_name, children, cwd=ROOT):
    path = STATE / log_name
    with path.open('ab') as log:
        process = subprocess.Popen(command, cwd=cwd, stdout=log, stderr=log,
                                   stdin=subprocess.DEVNULL, start_new_session=True)
    children.append(process)
    return process, path


def wait_ready(process, check, path):
    deadline = time.monotonic() + 45
    while time.monotonic() < deadline:
        if process.poll() is not None:
            raise RuntimeError(f'服务启动失败，日志：{path}')
        if check():
            return
        time.sleep(.2)
    raise RuntimeError(f'服务未在45秒内就绪，日志：{path}')


def main():
    if len(sys.argv) > 1:
        if sys.argv[1:] in (['--help'], ['-h']):
            print('用法：./start.sh 或 ./arena up\n启动数据库、后端和网页；重复执行复用已有服务，不启动仿真。')
            return
        raise RuntimeError('不支持的参数；使用 ./start.sh --help 查看用法')
    STATE.mkdir(parents=True, exist_ok=True)
    with (STATE / 'start.lock').open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise RuntimeError('已有启动或关闭任务正在执行，请稍候再试') from None
        backend = listening(17900)
        frontend = listening(15173)
        if backend and not backend_ready():
            raise RuntimeError('17900端口被其他服务占用或Arena后端暂不可用；未终止现有进程')
        if frontend and not frontend_ready():
            raise RuntimeError('15173端口被其他服务占用；未终止现有进程')
        required = ['docker'] + ([] if backend else ['cargo']) + ([] if frontend else ['npm'])
        for command in required:
            if not shutil.which(command):
                raise RuntimeError(f'缺少命令：{command}')
        children = []
        try:
            print('启动 PostgreSQL…', flush=True)
            run([sys.executable, 'tools/database/local.py', 'start'])
            if backend:
                print('后端已运行，继续使用。', flush=True)
            else:
                print('编译并启动后端…', flush=True)
                run(['cargo', 'build', '--offline', '-p', 'arena-runtime'])
                process, path = launch([sys.executable, 'tools/database/local.py', 'run', '--',
                                       'target/debug/arena-runtime', '--config', 'configs/infantry-local.json'],
                                      'backend.log', children)
                wait_ready(process, backend_ready, path)
            if frontend:
                print('前端已运行，继续使用。', flush=True)
            else:
                if not (ROOT / 'frontend/node_modules/.bin/vite').exists():
                    print('安装前端依赖…', flush=True)
                    run(['npm', 'ci'], ROOT / 'frontend')
                print('启动前端…', flush=True)
                process, path = launch(['npm', 'run', 'dev', '--', '--port', '15173', '--strictPort'],
                                      'frontend.log', children, ROOT / 'frontend')
                wait_ready(process, frontend_ready, path)
        except BaseException:
            # Roll back only children from this invocation; never stop reused services or the DB.
            for process in reversed(children):
                if process.poll() is None:
                    try:
                        os.killpg(process.pid, signal.SIGTERM)
                    except ProcessLookupError:
                        pass
            raise
        print(f'\nArena 已就绪：{URL}\n服务在后台运行，可以关闭此终端。场景仿真需在编辑器中启动。', flush=True)


if __name__ == '__main__':
    try:
        main()
    except KeyboardInterrupt:
        print('\n启动已取消。', file=sys.stderr)
        sys.exit(130)
    except (RuntimeError, OSError, subprocess.CalledProcessError) as error:
        print(f'启动失败：{error}', file=sys.stderr)
        sys.exit(1)
