"""Actual isolated business fixture; only SocketCAN and serial, no controller IPC."""
import json
from collections import deque
import math
import os
from pathlib import Path
import select
import socket
import struct
import time

can = socket.socket(socket.PF_CAN, socket.SOCK_RAW, socket.CAN_RAW)
can.bind(('can0',))
can.setblocking(False)
can.setsockopt(socket.SOL_SOCKET, 35, 1)  # Kernel arrival stamps, including while Worker is stopped.
serial = os.open('/dev/imu', os.O_RDONLY | os.O_NONBLOCK | os.O_NOCTTY)
frame = struct.Struct('<IB3x8s')
direction = int(os.environ.get('DIRECTION', '1'))
aliased = os.environ.get('PROTOCOL') == 'A0'
recent_feedback_wall_ns = deque(maxlen=512)
feedback = imu = remotes = 0
last_remote = None
encoders = set()
pending = bytearray()
next_send = next_report = 0
while True:
    now = time.monotonic()
    if now >= next_send:
        if aliased:
            can.send(frame.pack(0x141, 8, bytes([0xa0, 0, 0, 0]) + struct.pack('<h', direction * 8192) + bytes(2)))
        else:
            can.send(frame.pack(0x1ff, 8, struct.pack('>h', direction * 15000) + bytes(6)))
        next_send = now + .004
    readable, _, _ = select.select([can, serial], [], [], .001)
    if can in readable:
        for _ in range(128):
            try:
                raw, ancillary, _, _ = can.recvmsg(16, 64)
            except BlockingIOError:
                break
            address, size, data = frame.unpack(raw)
            if address == (0x141 if aliased else 0x205) and size == 8:
                feedback += 1
                encoders.add(struct.unpack_from('<H' if aliased else '>H', data, 6 if aliased else 0)[0])
                for level, kind, stamp in ancillary:
                    if level == socket.SOL_SOCKET and kind == 35:
                        sec, nsec = struct.unpack('qq', stamp)
                        recent_feedback_wall_ns.append(sec * 1_000_000_000 + nsec)
    if serial in readable:
        pending.extend(os.read(serial, 8192))
        while len(pending) >= 3:
            offset = pending.find(b'\x55\xaa')
            if offset < 0:
                del pending[:-2]
                break
            del pending[:offset]
            if len(pending) < 3:
                break
            size = {1: 27, 2: 55}.get(pending[2])
            if size is None:
                del pending[0]
                continue
            if len(pending) < size:
                break
            if pending[2] == 1:
                assert all(math.isfinite(v) for v in struct.unpack_from('<6f', pending, 3))
                imu += 1
            else:
                remotes += 1
                last_remote = list(struct.unpack_from('<13i', pending, 3))
            del pending[:size]
    if feedback and imu:
        Path('/work/ready').touch()
    if now >= next_report:
        Path('/work/sample.tmp').write_text(json.dumps({'feedback': feedback, 'imu': imu,
            'encoders': len(encoders), 'recent_feedback_wall_ns': list(recent_feedback_wall_ns), 'remote_frames': remotes, 'last_remote': last_remote, 'network_namespace': os.readlink('/proc/self/ns/net')}))
        Path('/work/sample.tmp').replace('/work/sample.json')
        next_report = now + .05
