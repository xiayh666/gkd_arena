"""Read-only UDP observer inside each robot; identical ports intentionally test isolation."""
import json
from pathlib import Path
import socket
import select
import os
import struct
import time

sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
sock.bind(('127.0.0.1', 8080))
can = socket.socket(socket.PF_CAN, socket.SOCK_RAW, socket.CAN_RAW)
can.setsockopt(socket.SOL_CAN_RAW, socket.CAN_RAW_FILTER, b''.join(struct.pack('<II', key, 0x7ff) for key in [0x205, 0x206, 0x207]))
can.setsockopt(socket.SOL_SOCKET, 35, 1)  # Linux SO_TIMESTAMPNS, kernel receive time.
can.bind(('can0',))
can.setblocking(False)
feedback = {str(key): {'previous': 0, 'frames': 0, 'max_gap_us': 0, 'gaps_over_2ms': 0,
    'invalid_encoder_frames': 0, 'first_invalid_encoder_ns': 0, 'last_encoder': 0} for key in [0x205, 0x206, 0x207]}
Path('/work/observer.ready').touch()
names, values, states = {}, {}, {}
state_sample_ns = 0
state_transitions = []
next_report = 0
while True:
    readable, _, _ = select.select([sock, can], [], [], .01)
    data = sock.recv(65535) if sock in readable else b''
    if can in readable:
        for _ in range(64):
            try:
                raw, ancillary, _, _ = can.recvmsg(16, 64)
            except BlockingIOError:
                break
            for level, kind, stamp in ancillary:
                if level == socket.SOL_SOCKET and kind == 35:
                    sec, nsec = struct.unpack('qq', stamp)
                    tick = sec * 1_000_000_000 + nsec
                    item = feedback[str(struct.unpack_from('<I', raw)[0] & 0x7ff)]
                    encoder = struct.unpack_from('>H', raw, 8)[0]
                    item['last_encoder'] = encoder
                    if encoder >= 8192:
                        item['invalid_encoder_frames'] += 1
                        if not item['first_invalid_encoder_ns']:
                            item['first_invalid_encoder_ns'] = time.monotonic_ns()
                    if item['previous']:
                        gap = tick - item['previous']
                        item['max_gap_us'] = max(item['max_gap_us'], gap / 1000)
                        item['gaps_over_2ms'] += gap > 2_000_000
                    item['previous'] = tick
                    item['frames'] += 1
    offset = 0
    while len(data) - offset >= 3:
        size, kind = struct.unpack_from('<HB', data, offset)
        if size < 3 or size > len(data) - offset:
            break
        frame = data[offset:offset+size]
        if kind == 0 and size >= 8:
            key = struct.unpack_from('<I', frame, 3)[0]
            names[key] = frame[8:8+frame[7]].decode()
        elif kind == 1 and size == 15:
            key, value = struct.unpack_from('<Id', frame, 3)
            if key in names:
                values[names[key]] = value
                if names[key] == 'robot.state':
                    state_sample_ns = time.monotonic_ns()
                    state = str(int(value))
                    if not state_transitions or state_transitions[-1]['state'] != int(value):
                        state_transitions.append({'state': int(value), 'monotonic_ns': state_sample_ns})
                    states[state] = states.get(state, 0) + 1
        offset += size
    if time.monotonic() >= next_report:
        Path('/work/telemetry.tmp').write_text(json.dumps({'values': values, 'states': states, 'yaw_feedback': feedback['517'], 'gimbal_feedback': feedback, 'state_sample_ns': state_sample_ns, 'state_transitions': state_transitions, 'cpu_affinity': sorted(os.sched_getaffinity(0))}))
        Path('/work/telemetry.tmp').replace('/work/telemetry.json')
        next_report = time.monotonic() + .05
