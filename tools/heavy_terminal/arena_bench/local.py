"""Manual operator console and socket transport, with no device or network I/O."""
from contextlib import contextmanager
import grp
import json
import os
from pathlib import Path
import select
import socketserver
import stat
import sys
import termios
import threading
import time
import tty

from .terminal import Client, Terminal

ENDPOINT = Path("/run/arena-heavy/terminal.sock")


def serve_peer(terminal, stream, output):
    peer = Client()
    try:
        while line := stream.readline(2050):
            if not line.endswith(b"\n") or len(line) > 2049:
                return
            reply = terminal.handle(peer, line[:-1])
            data = json.dumps(reply, allow_nan=False, separators=(",", ":")).encode()
            if len(data) > 4096:
                return
            output.write(data + b"\n")
            output.flush()
    except (OSError, ValueError, OverflowError, RecursionError):
        # No wire data or authorization handles in logs.
        pass
    finally:
        terminal.close(peer)


class _Handler(socketserver.StreamRequestHandler):
    timeout = 90

    def handle(self):
        serve_peer(self.server.terminal, self.rfile, self.wfile)


class _Server(socketserver.ThreadingUnixStreamServer):
    daemon_threads = True
    request_queue_size = 8

    def __init__(self, terminal):
        self.terminal = terminal
        self._slots = threading.BoundedSemaphore(8)
        super().__init__(str(ENDPOINT), _Handler, bind_and_activate=False)

    def process_request(self, request, address):
        if not self._slots.acquire(blocking=False):
            self.shutdown_request(request)
            return
        try:
            super().process_request(request, address)
        except BaseException:
            self._slots.release()
            raise

    def process_request_thread(self, request, address):
        try:
            super().process_request_thread(request, address)
        finally:
            self._slots.release()


def _directory_group():
    directory = ENDPOINT.parent.lstat()
    try:
        group = grp.getgrnam("arena-heavy").gr_gid
    except KeyError:
        raise ValueError("缺少 arena-heavy 组") from None
    if (os.geteuid() == 0 or directory.st_uid != os.geteuid() or
            not stat.S_ISDIR(directory.st_mode) or directory.st_gid != group or
            directory.st_mode & 0o777 != 0o750):
        raise ValueError("/run/arena-heavy 应由普通台架用户持有，组为 arena-heavy，权限为 0750")
    return group


@contextmanager
def _listening(terminal):
    group = _directory_group()
    with _Server(terminal) as server:
        # Never unlink another process's socket, even if it appears stale.
        previous = os.umask(0o177)
        try:
            server.server_bind()
        finally:
            os.umask(previous)
        original = ENDPOINT.lstat()
        try:
            os.chown(ENDPOINT, -1, group)
            os.chmod(ENDPOINT, 0o660)
            server.server_activate()
            thread = threading.Thread(target=server.serve_forever, args=(.05,), daemon=True)
            thread.start()
            try:
                yield
            finally:
                server.shutdown()
                thread.join()
        finally:
            if ENDPOINT.exists() and os.path.samestat(original, ENDPOINT.lstat()):
                ENDPOINT.unlink()


def _wait_for_operator(terminal, fd):
    print("左臂台架正在等待网页申请。尚未连接设备。按 Q 回车退出。", flush=True)
    previous = None
    while True:
        run = terminal.reservation()
        if run != previous:
            previous = run
            termios.tcflush(fd, termios.TCIFLUSH)
            if run is None:
                print("申请已失效。等待重新申请。", flush=True)
            else:
                print("请在现场核对左臂、标定和负载，支撑机械臂，清空活动范围并确认硬件急停可用。"
                      "\n输入网页上的六位核对码后回车将立即开始四轴检查、使能、保持，并可能回拉。"
                      "\n停止或断线时失能，重力轴可能下落。未准备好请按 Q 回车退出。", flush=True)
        if not select.select([fd], [], [], .05)[0]:
            continue
        entered = os.read(fd, 4096)
        if not entered or entered.strip().lower() == b"q":
            raise EOFError
        if run and entered.isascii() and terminal.approve(run, entered.strip().decode("ascii")):
            return
        print("核对码无效或当前申请已过期，未启动。", flush=True)


def _foreground(fd):
    if os.tcgetpgrp(fd) != os.getpgrp():
        raise RuntimeError("台架已离开前台")


class BenchPanel:
    """The small portion of the menu 4 panel consumed by the bench loop."""
    speed = .10
    acceleration = .40
    message = "等待编码器反馈"

    def __init__(self, axes, fd):
        self.terminal = Terminal(axes)
        self._fd = fd

    def keys(self, timeout):
        """No keyboard input can become a trajectory, calibration or tuning command."""
        _foreground(self._fd)
        if select.select([self._fd], [], [], timeout)[0]:
            chars = os.read(self._fd, 4096)
            if not chars or any(c in chars for c in b" \x03\x1b"):
                return b" "
        return b""

    def check(self):
        """Guard the original exchange path during preparation as well as motion."""
        if self.keys(0):
            self.terminal.stopping()
            raise KeyboardInterrupt
        self.terminal.check()


@contextmanager
def supervised_bench(axes):
    fd = sys.stdin.fileno()
    if (not os.isatty(fd) or os.tcgetpgrp(fd) != os.getpgrp() or
            not termios.tcgetattr(fd)[3] & termios.ICANON or
            any(os.getenv(name) for name in ("SSH_CONNECTION", "SSH_CLIENT", "SSH_TTY"))):
        raise ValueError("仅可由现场人员通过前台交互终端确认")
    panel = BenchPanel(axes, fd)
    with _listening(panel.terminal):
        _wait_for_operator(panel.terminal, fd)
        try:
            old = termios.tcgetattr(fd)
            try:
                # Take stop keys during preparation. Do not flush a stop
                # pressed just after the operator finished entering the code.
                tty.setcbreak(fd, termios.TCSANOW)
                panel.check()
                yield panel
            finally:
                termios.tcsetattr(fd, termios.TCSAFLUSH, old)
        finally:
            # Keep a brief read-only window for an operator checking stop status.
            # If the loop never reached its independent readback, do not infer it.
            panel.terminal.finished(False)
            time.sleep(5)
