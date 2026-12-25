#!/usr/bin/env python3
"""Bounded two-rig Webots/SocketCAN/PTY integration test. No RoboCtrl or host devices.

This is an internal protocol fixture, not the robot product's model or a scene editor.
Run after cargo build -p arena-webots. Evidence is kept in a new private /tmp directory.
"""
import argparse
import copy
import json
import math
import os
from pathlib import Path
import pty
import select
import signal
import socket
import struct
import subprocess
import sys
import tempfile
import time
import tty

CAN = struct.Struct("<IB3x8s")
HEADER = struct.Struct("<BBH16sQ")  # version, kind, endpoint, run identity, source time
MAX_AGE_NS = 50_000_000


def save(path, value):
    temporary = path.with_suffix(".tmp")
    temporary.write_text(json.dumps(value, indent=2))
    temporary.replace(path)


def read(path):
    try:
        return json.loads(path.read_text())
    except (FileNotFoundError, json.JSONDecodeError):
        return None


def stop(child):
    if child.poll() is not None:
        return
    os.killpg(child.pid, signal.SIGCONT)
    os.killpg(child.pid, signal.SIGTERM)
    try:
        child.wait(timeout=8)
    except subprocess.TimeoutExpired:
        os.killpg(child.pid, signal.SIGKILL)
        child.wait(timeout=3)


def physics_pid(process_group):
    """Identify only the Webots executable owned by this fixture's launch group."""
    matches = []
    for entry in Path("/proc").iterdir():
        if not entry.name.isdigit():
            continue
        try:
            pid = int(entry.name)
            if os.getpgid(pid) == process_group and (entry / "exe").resolve().name == "webots-bin":
                matches.append(pid)
        except (OSError, ProcessLookupError):
            continue
    if len(matches) != 1:
        raise RuntimeError("cannot identify this fixture's sole Webots physics process")
    return matches[0]


def require_isolation(expected):
    actual = os.readlink("/proc/self/ns/net")
    if actual == expected:
        raise RuntimeError("refusing to create or use CAN in the host network namespace")
    return actual


def business(args):
    require_isolation(args.host_namespace)
    root = args.root
    can = socket.socket(socket.PF_CAN, socket.SOCK_RAW, socket.CAN_RAW)
    can.bind(("can0",))
    can.setblocking(False)
    serial = os.open("/dev/ttyIMU", os.O_RDONLY | os.O_NONBLOCK | os.O_NOCTTY)
    received, imu_frames, sent = 0, 0, 0
    encoders, pending = set(), bytearray()
    deadline = time.monotonic() + 45
    started, next_command = None, 0
    try:
        while time.monotonic() < deadline:
            now = time.monotonic()
            if started is None and (root / "start.json").exists():
                started = read(root / "start.json")["monotonic_ns"] / 1e9
            elapsed = now - started if started is not None else -1
            if elapsed >= 2.2:
                break
            if 0 <= elapsed < 1.6 and now >= next_command:
                value = args.direction * (15000 if elapsed < 0.8 else -15000)
                can.send(CAN.pack(0x1ff, 8, struct.pack(">h", value) + bytes(6)))
                sent += 1
                next_command = now + 0.004
            ready, _, _ = select.select([can, serial], [], [], 0.002)
            if can in ready:
                for _ in range(128):
                    try:
                        raw = can.recv(CAN.size)
                    except BlockingIOError:
                        break
                    can_id, size, payload = CAN.unpack(raw)
                    if can_id == 0x205 and size == 8:
                        received += 1
                        encoders.add(struct.unpack_from(">H", payload)[0])
            if serial in ready:
                pending.extend(os.read(serial, 8192))
                while len(pending) >= 27:
                    offset = pending.find(b"\x55\xaa\x01")
                    if offset < 0:
                        del pending[:-2]
                        break
                    del pending[:offset]
                    if len(pending) < 27:
                        break
                    values = struct.unpack_from("<6f", pending, 3)
                    if not all(math.isfinite(v) for v in values):
                        raise RuntimeError("non-finite IMU bytes on PTY")
                    imu_frames += 1
                    del pending[:27]
        save(root / "business.json", {"commands_sent": sent,
            "can_feedback_received": received, "distinct_encoders": len(encoders),
            "imu_frames_received": imu_frames})
    finally:
        can.close()
        os.close(serial)


def namespace(args):
    ns = require_isolation(args.host_namespace)
    root = args.root
    subprocess.run(["ip", "link", "set", "lo", "up"], check=True)
    subprocess.run(["ip", "link", "add", "can0", "type", "vcan"], check=True)
    subprocess.run(["ip", "link", "set", "can0", "up"], check=True)
    master, slave = pty.openpty()
    tty.setraw(slave)
    os.symlink(os.ttyname(slave), "/dev/ttyIMU")
    os.set_blocking(master, False)
    can = socket.socket(socket.PF_CAN, socket.SOCK_RAW, socket.CAN_RAW)
    can.bind(("can0",))
    can.setblocking(False)
    channel = socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM)
    channel.bind(str(root / "gateway.sock"))
    channel.setblocking(False)
    child = subprocess.Popen(["/usr/bin/python3", "/probe.py", "--business",
        "--root", str(root), "--host-namespace", args.host_namespace,
        "--direction", str(args.direction)])
    generation = bytes(read(root / "controller.json")["generation"])
    counts = {"namespace": ns, "can_forwarded": 0, "feedback_forwarded": 0,
        "imu_forwarded": 0, "stale_dropped": 0, "last_sample_ns": 0}
    report_at = 0
    try:
        while True:
            ready, _, _ = select.select([can, channel], [], [], 0.0005)
            if can in ready:
                for _ in range(128):
                    try:
                        raw = can.recv(CAN.size)
                    except BlockingIOError:
                        break
                    packet = HEADER.pack(1, 1, 0, generation, time.monotonic_ns()) + raw
                    try:
                        channel.sendto(packet, str(root / "controller.sock"))
                        counts["can_forwarded"] += 1
                    except (FileNotFoundError, BlockingIOError, ConnectionRefusedError):
                        pass
            if channel in ready:
                for _ in range(128):
                    try:
                        data, peer = channel.recvfrom(4096)
                    except BlockingIOError:
                        break
                    if peer != str(root / "controller.sock") or len(data) < HEADER.size:
                        continue
                    version, kind, index, identity, sampled = HEADER.unpack_from(data)
                    if version != 1 or index != 0 or identity != generation:
                        continue
                    age = time.monotonic_ns() - sampled
                    if not 0 <= age <= MAX_AGE_NS:
                        counts["stale_dropped"] += 1
                        continue
                    payload = data[HEADER.size:]
                    entries = [(kind, index, payload)]
                    if kind == 5:
                        if len(payload) < 2:
                            raise RuntimeError('missing physical sample count')
                        count, = struct.unpack_from('<H', payload)
                        offset, entries = 2, []
                        for _ in range(count):
                            entry_kind, endpoint, size = struct.unpack_from('<BHH', payload, offset)
                            offset += 5
                            if offset + size > len(payload):
                                raise RuntimeError('truncated physical sample')
                            entries.append((entry_kind, endpoint, payload[offset:offset+size]))
                            offset += size
                        if offset != len(payload):
                            raise RuntimeError('physical sample trailing bytes')
                    for entry_kind, endpoint, frame in entries:
                        if endpoint != 0:
                            raise RuntimeError('unexpected fixture endpoint')
                        if entry_kind == 2 and len(frame) == CAN.size:
                            try:
                                can.send(frame)
                                counts["feedback_forwarded"] += 1
                            except BlockingIOError:
                                pass
                        elif entry_kind == 3 and len(frame) == 27:
                            try:
                                os.write(master, frame)
                                counts["imu_forwarded"] += 1
                            except BlockingIOError:
                                pass
                    counts["last_sample_ns"] = sampled
            if time.monotonic() >= report_at:
                save(root / "gateway.json", counts)
                report_at = time.monotonic() + 0.02
            if child.poll() is not None and child.returncode != 0:
                raise RuntimeError("isolated CAN/PTY business fixture failed")
    finally:
        if child.poll() is None:
            child.terminate()
            child.wait(timeout=3)
        channel.close()
        can.close()
        os.close(master)
        os.close(slave)


def world_robot(name, root, x):
    return '''Robot {
 translation %s 0 0
 name "%s"
 controller "arena-webots"
 controllerArgs [ "%s" ]
 children [
  Shape { geometry Box { size 0.2 0.2 0.2 } }
  HingeJoint {
   jointParameters HingeJointParameters { axis 0 0 1 dampingConstant 0.1 }
   device [ RotationalMotor { name "axis" maxTorque 5 maxVelocity 20 }
            PositionSensor { name "axis_sensor" } ]
   endPoint Solid {
    translation 0.2 0 0
    children [ Shape { appearance PBRAppearance { baseColor 0.3 0.5 0.8 }
                       geometry Box { size 0.4 0.05 0.05 } }
               InertialUnit { name "gimbal_imu" }
               Gyro { name "gimbal_gyro" } ]
    boundingObject Box { size 0.4 0.05 0.05 }
    physics Physics { density -1 mass 1 }
   }
  }
 ]
 boundingObject Box { size 0.2 0.2 0.2 }
 physics Physics { density -1 mass 100 }
}
''' % (x, name, root / "controller.json")


def probe(args):
    repository = Path(__file__).resolve().parents[2]
    binary = repository / "target/debug/arena-webots"
    if not binary.is_file():
        raise RuntimeError("first run cargo build -p arena-webots")
    root = Path(tempfile.mkdtemp(prefix="arena-t3-"))
    host_ns = os.readlink("/proc/self/ns/net")
    models = json.loads((repository / "crates/arena-devices/src/models.json").read_text())
    model = copy.deepcopy(next(m for m in models if m["name"] == "DJI_GM6020"))
    model["name"] = "fixture_motor_from_json"
    controller = root / "controllers/arena-webots"
    controller.mkdir(parents=True)
    (controller / "arena-webots").symlink_to(binary)
    worlds = root / "worlds"
    worlds.mkdir()
    children, logs, robots = [], [], []
    webots = None
    try:
        for index, name in enumerate(("robot-a", "robot-b")):
            directory = root / name
            directory.mkdir(mode=0o700)
            config = {"robot_id": name, "models": [model],
                "hardware": {"schema_version": 1, "joints": ["axis"],
                    "command_timeout_ms": 50, "sample_timeout_ms": 50,
                    "motors": [{"name": "fixture", "model": model["name"], "bus": "can0", "id": 1, "joint": "axis"}]},
                "buses": ["can0"], "socket": str(directory / "controller.sock"),
                "peer": str(directory / "gateway.sock"), "diagnostic": str(directory / "physical.json"),
                "imu_prefix": "gimbal", "max_joint_torque_nm": 5}
            config['definition'] = {'devices': config.pop('hardware'), 'models': config.pop('models'),
                'imus': [{'name': 'gimbal', 'orientation_device': 'gimbal_imu',
                    'gyro_device': 'gimbal_gyro', 'serial_port': 'imu'}]}
            config.pop('imu_prefix')
            config.update(generation=list(os.urandom(16)), serial_ports=['imu'],
                enabled_file=str(directory / 'enabled'), fault_file=str(directory / 'fault'))
            (directory / 'enabled').touch()
            save(directory / "controller.json", config)
            (directory / "controller.json").chmod(0o600)
            robots.append(world_robot(name, directory, index * 2 - 1))
            command = ["bwrap", "--unshare-user", "--uid", "0", "--gid", "0",
                "--unshare-pid", "--unshare-net", "--unshare-ipc", "--unshare-uts",
                "--die-with-parent", "--new-session", "--cap-add", "CAP_NET_ADMIN",
                "--ro-bind", "/usr", "/usr", "--symlink", "usr/bin", "/bin",
                "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64",
                "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp", "--tmpfs", "/run",
                "--dir", str(root), "--bind", str(directory), str(directory),
                "--ro-bind", str(Path(__file__).resolve()), "/probe.py", "--",
                "/usr/bin/python3", "/probe.py", "--namespace", "--root", str(directory),
                "--host-namespace", host_ns, "--direction", str(1 if index == 0 else -1)]
            log = (directory / "namespace.log").open("w")
            logs.append(log)
            children.append(subprocess.Popen(command, stdout=log, stderr=subprocess.STDOUT,
                start_new_session=True, env={"PATH": "/usr/bin:/bin", "LANG": "C.UTF-8"}))
        world = worlds / "rig.wbt"
        world.write_text('#VRML_SIM R2025a utf8\nWorldInfo { basicTimeStep 2 gravity 0 }\n'
            'Viewpoint { position 0 -4 3 orientation 1 0 0 0.9 }\n' + "\n".join(robots))
        with socket.socket() as reservation:
            reservation.bind(("127.0.0.1", 0))
            port = reservation.getsockname()[1]
        log = (root / "webots.log").open("w")
        logs.append(log)
        webots = subprocess.Popen(["xvfb-run", "--auto-servernum", "webots", "--batch",
            "--no-rendering", "--minimize", "--mode=realtime", "--stdout", "--stderr",
            "--port=" + str(port), str(world)], stdout=log, stderr=subprocess.STDOUT, start_new_session=True)
        deadline = time.monotonic() + 40
        while True:
            if webots.poll() is not None or any(p.poll() is not None for p in children):
                raise RuntimeError("fixture exited before ready; inspect logs")
            if all((read(root / name / "physical.json") or {}).get("sequence", 0) >= 5
                   and (read(root / name / "gateway.json") or {}).get("feedback_forwarded", 0) > 5
                   for name in ("robot-a", "robot-b")):
                break
            if time.monotonic() > deadline:
                raise RuntimeError("Webots did not produce physical samples within 40s")
            time.sleep(0.05)
        started = time.monotonic_ns()
        for name in ("robot-a", "robot-b"):
            save(root / name / "start.json", {"monotonic_ns": started})
        snapshots = {}
        for label, at in (("positive", 0.65), ("reverse", 1.4), ("expired", 2.1)):
            while time.monotonic_ns() - started < at * 1e9:
                time.sleep(0.01)
            snapshots[label] = {name: read(root / name / "physical.json") for name in ("robot-a", "robot-b")}
        deadline = time.monotonic() + 5
        while not all((root / name / "business.json").exists() for name in ("robot-a", "robot-b")):
            if time.monotonic() > deadline:
                raise RuntimeError("business fixtures did not finish")
            time.sleep(0.02)
        reports = {name: read(root / name / "business.json") for name in ("robot-a", "robot-b")}
        for name, direction in (("robot-a", 1), ("robot-b", -1)):
            if snapshots["positive"][name]["joints"]["axis"]["position_rad"] * direction <= 0.05:
                raise RuntimeError("expected opposite real joint motion: " + name)
            if snapshots["reverse"][name]["commands"]["axis"]["value"] * direction >= 0:
                raise RuntimeError("reverse command did not reach physics: " + name)
            if snapshots["expired"][name]["commands"]["axis"] != {"mode": "torque", "value": 0.0}:
                raise RuntimeError("expired command still applies force: " + name)
            if reports[name]["can_feedback_received"] < 100 or reports[name]["distinct_encoders"] < 10 or reports[name]["imu_frames_received"] < 100:
                raise RuntimeError("missing native CAN/PTY feedback: " + name)
        if read(root / "robot-a/gateway.json")["namespace"] == read(root / "robot-b/gateway.json")["namespace"]:
            raise RuntimeError("robots share a network namespace")
        physics = physics_pid(webots.pid)
        before = {name: read(root / name / "gateway.json") for name in ("robot-a", "robot-b")}
        # Freeze only Webots, leaving both controller IO threads and isolated gateways running.
        os.kill(physics, signal.SIGSTOP)
        time.sleep(0.025)
        cached = {name: read(root / name / "gateway.json") for name in ("robot-a", "robot-b")}
        time.sleep(0.12)
        frozen = {name: read(root / name / "gateway.json") for name in ("robot-a", "robot-b")}
        time.sleep(0.1)
        after = {name: read(root / name / "gateway.json") for name in ("robot-a", "robot-b")}
        for name in frozen:
            if cached[name]["feedback_forwarded"] <= before[name]["feedback_forwarded"]:
                raise RuntimeError("controller feedback thread did not run independently: " + name)
            if frozen[name]["feedback_forwarded"] != after[name]["feedback_forwarded"]:
                raise RuntimeError("feedback continues after physics stopped: " + name)
        result = {"passed": True, "evidence_directory": str(root), "robot_count": 2,
            "world_count": 1, "uses_real_webots": True, "uses_socketcan_and_pty": True,
            "uses_roboctrl": False, "models_loaded_from_json": True,
            "business": reports, "snapshots": snapshots,
            "cached_feedback_while_physics_stopped": cached, "stopped_physics": after}
        save(root / "report.json", result)
        print(json.dumps(result, indent=2))
    except BaseException:
        print("Evidence retained at " + str(root), file=sys.stderr)
        raise
    finally:
        if webots is not None:
            stop(webots)
        for child in reversed(children):
            stop(child)
        for log in logs:
            log.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--namespace", action="store_true")
    modes.add_argument("--business", action="store_true")
    parser.add_argument("--root", type=Path)
    parser.add_argument("--host-namespace")
    parser.add_argument("--direction", type=int, choices=(-1, 1), default=1)
    args = parser.parse_args()
    if args.namespace:
        namespace(args)
    elif args.business:
        business(args)
    else:
        probe(args)


if __name__ == "__main__":
    main()
