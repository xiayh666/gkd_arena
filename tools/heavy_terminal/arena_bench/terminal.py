"""A one-shot Arena terminal receiver for a manually supervised Heavy bench.

No I/O here. A disconnect requests the physical console's normal stop path.
Transports cannot approve startup.
"""
from dataclasses import dataclass
import secrets
import threading
import time

from .protocol import PROTOCOL, joint_limits, parse, target, vector

LEASE = .500
FRAME = .100
FEEDBACK = .200
RESERVATION = 60.
STARTUP = 5.
LIVE = ("active", "recovering")
RUNNING = ("starting", *LIVE)


@dataclass(eq=False, repr=False)
class Client:
    """One object per accepted connection, discarded on transport failure."""
    last_id: int = 0
    ticket: str = ""
    expires: float = 0.
    run: str = ""
    closed: bool = False


class Terminal:
    def __init__(self, axes, clock=time.monotonic):
        self._limits = joint_limits(axes)
        self._clock = clock
        self._lock = threading.Lock()
        self._owner = None
        self._run = secrets.token_hex(16)
        self._phase = "waiting"
        self._message = "等待申请，尚未启动台架"
        self._pending = None
        self._sample = None
        self._lease = ""
        self._confirmation = ""
        self._sequence = 0

    def _retire(self):
        self._pending = self._sample = self._owner = None
        self._lease = ""
        self._confirmation = ""
        if self._phase == "reserved":
            # A previous operator's local confirmation must never start a new lease.
            self._run = secrets.token_hex(16)
            self._phase = "waiting"
            self._message = "申请已结束，尚未启动台架"
        elif self._phase in RUNNING:
            self._phase = "stopping"
            self._message = "正在停止，尚未确认四轴失能"

    def _expire(self, now):
        if self._owner is None:
            return
        if (now >= self._lease_due or
                self._phase == "reserved" and now >= self._reserve_due or
                self._phase in RUNNING and now >= self._frame_due or
                self._phase == "starting" and now >= self._start_due or
                self._sample is not None and now >= self._sample[0] + FEEDBACK):
            self._retire()

    def _snapshot(self, now):
        joints = velocities = age = None
        if self._phase in LIVE:
            stamp, joints, velocities = self._sample
            age = int((now - stamp)*1000)
        return dict(protocol=PROTOCOL, run=self._run, phase=self._phase, limits=self._limits,
                    joints=joints, velocities=velocities, ageMs=age, message=self._message)

    def close(self, peer):
        with self._lock:
            peer.closed = True
            peer.ticket = ""
            if peer is self._owner:
                self._retire()

    def handle(self, peer, line):
        try:
            data = parse(line)
        except (ValueError, OverflowError, RecursionError):
            self.close(peer)
            raise
        with self._lock:
            now = self._clock()
            self._expire(now)
            op = data["request"]
            action = op["action"]
            reply = dict(type="bench", id=data["id"])

            def error(reason):
                peer.ticket = ""
                if self._owner is peer:
                    self._retire()
                return dict(reply, state=reason)

            if peer.closed or data["id"] <= peer.last_id:
                return error("rejected")
            peer.last_id = data["id"]
            if action == "state" and self._owner is peer:
                return error("rejected")
            if action in ("claim", "send"):
                ticket, peer.ticket = peer.ticket, ""
                if (peer.run != self._run or now >= peer.expires or
                        not secrets.compare_digest(ticket, data["ticket"])):
                    return error("expired")

            if action == "claim":
                if self._phase != "waiting" or self._owner is not None:
                    return error("busy")
                self._owner = peer
                self._lease = secrets.token_hex(32)
                self._sequence = 0
                self._phase = "reserved"
                self._lease_due = now + LEASE
                self._reserve_due = now + RESERVATION
                self._message = "等待现场确认，尚未启动台架"
                reply["lease"] = self._lease
                # Observers know the run ID, but only the owner receives
                # this new, independent code, once, on the claim receipt.
                self._confirmation = reply["confirmation"] = secrets.token_hex(3)
            elif action in ("send", "release"):
                if self._owner is not peer or not secrets.compare_digest(self._lease, op["lease"]):
                    return error("expired")
                if action == "release":
                    self._retire()
                    peer.ticket = ""
                else:
                    if op["sequence"] <= self._sequence:
                        return error("rejected")
                    try:
                        pose = target(op["values"], self._limits)
                    except ValueError:
                        return error("rejected")
                    if pose is not None:
                        if self._phase != "active" or self._pending is not None:
                            return error("rejected")
                        # No queue. The loop must take it before its original nonce expires.
                        self._pending = (pose, peer.expires)
                    self._sequence = op["sequence"]
                    self._lease_due = now + LEASE
                    self._frame_due = now + FRAME

            if action != "release":
                peer.ticket = reply["ticket"] = secrets.token_hex(32)
                peer.expires = now + FRAME
                peer.run = self._run
            return dict(reply, state="ok", snapshot=self._snapshot(now))

    def reservation(self):
        """Visible to the local operator only after the first valid neutral frame."""
        with self._lock:
            now = self._clock()
            self._expire(now)
            if self._phase == "reserved" and self._sequence and now < self._frame_due:
                return self._run
            return None

    def approve(self, run, code):
        """Local console only. No message in the wire contract can do this."""
        with self._lock:
            now = self._clock()
            self._expire(now)
            if (self._phase != "reserved" or self._run != run or not self._sequence or
                    now >= self._frame_due or self._confirmation != code.lower()):
                return False
            self._confirmation = ""
            self._phase = "starting"
            self._start_due = now + STARTUP
            self._message = "现场已确认，正在准备四轴"
            return True

    def check(self):
        """Recheck in the bench thread before each stage, even if I/O stalls."""
        with self._lock:
            self._expire(self._clock())
            if self._phase not in RUNNING:
                raise RuntimeError("台架未获现场确认或操控已中断")

    def observe(self, stamp, joints, velocities, recovering, message, *, warmed_up=True):
        """Publish one coherent sample. Never freshen stale data at read time."""
        with self._lock:
            now = self._clock()
            self._expire(now)
            if (self._phase not in RUNNING or not stamp <= now < stamp + FEEDBACK or
                    self._sample and stamp <= self._sample[0] or
                    not vector(joints) or not vector(velocities)):
                self._retire()
                return False
            self._sample = (stamp, tuple(joints), tuple(velocities))
            if not warmed_up and self._phase == "starting":
                self._message = "正在建立四轴保持，暂不接受目标"
                return True
            self._phase = "recovering" if recovering else "active"
            if recovering:
                self._pending = None
            self._message = message[:160]
            return True

    def read(self):
        """The original bench understands space as its all-axis stop request."""
        with self._lock:
            now = self._clock()
            self._expire(now)
            if self._phase == "starting":
                return b""
            if self._phase not in LIVE:
                return b" "
            if self._pending is None:
                return b""
            pose, deadline = self._pending
            self._pending = None
            if now >= deadline or self._phase != "active":
                self._retire()
                return b" "
            return pose

    def stopping(self):
        with self._lock:
            self._retire()

    def finished(self, confirmed):
        """Only the bench can report completion of its four status reads."""
        with self._lock:
            self._retire()
            if self._phase == "stopping":
                self._phase = "disabled" if confirmed else "unconfirmed"
                self._message = ("四轴均已回读失能状态" if confirmed else
                                 "未确认四轴失能，请现场检查急停与供电")
