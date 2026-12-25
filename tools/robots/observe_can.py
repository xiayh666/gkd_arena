#!/usr/bin/env python3
"""Read only simulated wheel feedback inside the robot's isolated CAN namespace."""
import json
from pathlib import Path
import select
import socket
import struct
import time
import sys

can = socket.socket(socket.PF_CAN, socket.SOCK_RAW, socket.CAN_RAW)
can.setsockopt(socket.SOL_CAN_RAW, socket.CAN_RAW_FILTER,
               b''.join(struct.pack('=II', key, 0x7ff) for key in range(0x201, 0x205)))
bus = sys.argv[1] if len(sys.argv) > 1 else 'can0'
if bus not in ('can0', 'can1'):
    raise ValueError('invalid wheel bus')
can.bind((bus,))
can.setblocking(False)
Path('/work/observer.ready').touch()
wheels = {}
next_report = 0
while True:
    if select.select([can], [], [], .1)[0]:
        raw = can.recv(16)
        key, length = struct.unpack_from('=IB', raw)
        if length >= 6:
            encoder, speed, current = struct.unpack_from('>Hhh', raw, 8)
            wheels[str(key)] = {'encoder': encoder, 'rpm': speed, 'current': current,
                                'sample_monotonic_ns': time.monotonic_ns()}
    if time.monotonic() >= next_report:
        temporary = Path('/work/wheel-feedback.tmp')
        temporary.write_text(json.dumps({'wheels': wheels}))
        temporary.replace('/work/wheel-feedback.json')
        next_report = time.monotonic() + .25
