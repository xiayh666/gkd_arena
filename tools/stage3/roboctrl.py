#!/usr/bin/env python3
"""Bounded real native RoboCtrl acceptance, only in SceneRuntime-owned namespaces.
No native source/build/watchdog changes. Explicit test operator supplies normal remote frames.
"""
import argparse
import json
import math
import os
from pathlib import Path
import re
import resource
import signal
import socket
import struct
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from lifecycle import read, wait

REPO = Path(__file__).resolve().parents[2]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--assets', type=Path, required=True)
    parser.add_argument('--prototype-root', type=Path, required=True)
    parser.add_argument('--binary', type=Path, required=True)
    parser.add_argument('--native-gdb-script', type=Path, help='optional read-only native failure diagnosis; excluded from acceptance')
    parser.add_argument('--crossing', choices=('center','north_west','south_east','west_platform','east_platform'), help='single-robot thin-floor crossing acceptance')
    parser.add_argument('--editor-program', action='store_true', help='configure RoboCtrl executable and configuration through the editor before scene start')
    parser.add_argument('--editor-x', type=float, help='edit initial X and launch via the real Firefox editor in this fixture')
    parser.add_argument('--definition', type=Path, help='verify an existing robot definition and its exact PROTO instead of the legacy generated fixture')
    parser.add_argument('--gui', action='store_true', help='use the real desktop GPU/window instead of Xvfb software rendering')
    parser.add_argument('--idle-seconds', type=float, default=0, help='observe all running native programs and fresh physics before explicit operator unlock')
    parser.add_argument('--duration-seconds', type=float, default=0, help='strict sustained motion; no automatic rearm')
    parser.add_argument('--hold-neutral-seconds', type=float, default=0, help='hold all native controls operational with explicit neutral input; no chassis motion expected')
    parser.add_argument('--physics-only', action='store_true', help='omit appearance meshes; preserve identical collision/dynamics')
    parser.add_argument('--robot-count', type=int, choices=range(1, 7), default=2, help='number of isolated native robots in the same world')
    parser.add_argument('--native-realtime', action='store_true', help='diagnostic RTKit comparison on this fixture-owned native processes only')
    parser.add_argument('--runtime-scheduling', choices=('normal', 'auto', 'realtime'), help='use production host scheduling configuration, without post-start tuning')
    parser.add_argument('--runtime-pin-physical-cores', action='store_true', help='configure separate high-frequency physical cores using allowed host CPU topology')
    parser.add_argument('--native-timing-trace', action='store_true', help='diagnostic libc read/clock timing observer; excluded from acceptance')
    args = parser.parse_args()
    if args.editor_program and (args.editor_x is None or args.definition is None):
        parser.error('editor-program requires editor-x and definition')
    if args.crossing and (args.robot_count != 1 or args.duration_seconds <= 0):
        parser.error('crossing requires one robot and a strict positive duration')
    if args.duration_seconds and args.hold_neutral_seconds:
        parser.error('choose motion or neutral-hold acceptance, not both')
    if not math.isfinite(args.hold_neutral_seconds) or not 0 <= args.hold_neutral_seconds <= 600:
        parser.error('hold-neutral-seconds must be 0..600')
    crossing = {'center': [0,-2.1,.02,1,-1.0], 'north_west':[-4.5,1.4,.02,1,2.6], 'south_east':[4.5,-1.4,.02,-1,-2.6], 'west_platform':[-2.5,1.9,.22,-1,.7], 'east_platform':[2.5,-1.9,.22,1,-.7]}.get(args.crossing)
    names = list('abcdef')[:args.robot_count]
    if args.native_realtime and args.runtime_scheduling:
        parser.error('diagnostic post-start tuning cannot be combined with production scheduling')
    if args.native_timing_trace and args.native_gdb_script:
        parser.error('use one diagnostic observer per run')
    if args.runtime_pin_physical_cores and not args.runtime_scheduling:
        parser.error('physical core allocation requires explicit runtime-scheduling')
    cores = {}
    if args.runtime_pin_physical_cores:
        for cpu in sorted(os.sched_getaffinity(0)):
            topology = Path(f'/sys/devices/system/cpu/cpu{cpu}')
            package = int((topology / 'topology/physical_package_id').read_text())
            core = int((topology / 'topology/core_id').read_text())
            frequency = int((topology / 'cpufreq/cpuinfo_max_freq').read_text())
            cores.setdefault((package, core), {'cpu': cpu, 'package': package, 'core': core, 'max_frequency_khz': frequency})
    allocations = sorted(cores.values(), key=lambda item: (-item['max_frequency_khz'], item['cpu'] == 0, item['cpu']))[:args.robot_count]
    if args.runtime_pin_physical_cores and len(allocations) != args.robot_count:
        parser.error('not enough distinct allowed physical cores')
    if not math.isfinite(args.duration_seconds) or not 0 <= args.duration_seconds <= 600:
        parser.error('duration-seconds must be 0..600')
    assets, prototype, binary = args.assets.resolve(), args.prototype_root.resolve(), args.binary.resolve()
    root = Path(tempfile.mkdtemp(prefix='arena-native-'))
    print('Evidence:', root, flush=True)
    def save(name, value):
        (root / name).write_text(json.dumps(value, indent=2))
    model = read(assets / 'model.json')
    robot_version = read(assets / 'arena-import.json').get('robot_version', '1.0.0')
    if not args.definition:
        old = read(prototype / 'services/control/simulation/infantry-hardware.json')
        motors = []
        for entry in old['motors']:
            motor = {'name': entry['name'], 'model': entry['traits']['model'], 'bus': entry['bus'],
                'id': entry['id'], **entry['binding'], 'encoder_offset_rad': entry['encoder_offset_rad']}
            if motor['name'] == 'gimbal_yaw_motor':
                motor['encoder_offset_rad'] = model['drive']['cad_to_forward_yaw_rad']
            if 'simulation' in entry:
                motor['calibration'] = entry['simulation']
            motors.append(motor)
        profile = read(prototype / 'services/control/simulation/roboctrl-infantry.json')
        profile['serials'][0]['device'] = '/dev/serial1'
        # Keep the program's own referee-gated shooter policy; an unconnected port stays offline.
        profile['serials'].append({'name': 'referee', 'device': '/dev/referee', 'baud_rate': 115200, 'raw': True})
        profile['referee'] = {'serial_name': 'referee', 'offline_timeout': {'count': 500, 'unit': 'milliseconds'}, 'ui_enabled': False}
        profile['udp_servers'] = [{'key_': 'control_udp', 'address': '127.0.0.1', 'port': 11451}]
        profile['remote_loggers'] = [{'key_': 'telemetry', 'udp_name': 'control_udp', 'address': '127.0.0.1', 'port': 8080}]
        profile['robot']['motion_info']['remote_logger_key'] = 'telemetry'
        save('native.json', profile)
        save('robot.json', {'config_version': 1, 'id': 'infantry', 'version': robot_version,
            'model': {'prototype': str(assets / ('protos/GkdInfantryPhysics.proto' if args.physics_only else 'protos/GkdInfantryDrive.proto')),
                'diagnostic_position_device': 'chassis_gps',
                'wheel_contacts': [{'body_def': name.upper() + '_LINK',
                    'friction': model['drive']['coulomb_friction'][:2],
                    'slip': model['drive']['force_dependent_slip']} for name in model['drive']['wheel_names']]},
            'can_buses': ['can0', 'can1'], 'serial_ports': ['serial1', 'referee'],
            'programs': [{'id': 'observer', 'command': ['/usr/bin/python3', '/opt/robot/fixtures/telemetry.py'],
                    'ready_file': '/work/observer.ready'},
                {'id': 'roboctrl', 'critical': True, 'depends_on': ['observer'],
                    'command': ['/usr/bin/stdbuf', '-oL', '-eL', '/opt/robot/native/roboctrl',
                '--config', '/opt/robot/native/config.json', '--log', 'info']}],
            'read_only_mounts': [{'source': str(Path(__file__).resolve().parent / 'assets'), 'target': '/opt/robot/fixtures'}, {'source': str(binary), 'target': '/opt/robot/native/roboctrl'},
                {'source': str(root / 'native.json'), 'target': '/opt/robot/native/config.json'}],
            'hardware': {'devices': {'schema_version': 1, 'joints': old['joints'], 'motors': motors,
                'command_timeout_ms': 50, 'sample_timeout_ms': 50},
                'imus': [{'name': 'pitch', 'orientation_device': 'gimbal_imu',
                    'gyro_device': 'gimbal_gyro', 'serial_port': 'serial1'}],
                'remotes': [{'name': 'operator', 'serial_port': 'serial1'}]}})
    if args.definition:
        source = args.definition.resolve()
        definition = read(source)
        assert definition.get('id') == 'infantry', 'this operator fixture requires infantry controls'
        robot_version = definition['version']
        definition['model']['prototype'] = str((source.parent / definition['model']['prototype']).resolve())
        for mount in definition.get('read_only_mounts', []):
            mount['source'] = str((source.parent / mount['source']).resolve())
        save('robot.json', definition)
    if args.native_gdb_script:
        definition = read(root / 'robot.json')
        native = definition['programs'][1]
        inferior = native['command'][3:]
        if args.runtime_scheduling:
            # GDB forks an inferior: RESET_ON_FORK requires admission again before its exec.
            inferior = ['/opt/arena/worker', '--scheduled-program', 'roboctrl',
                '--scheduling-result', '/work/.gdb-inferior-scheduling.json', '--', *inferior]
        debugger = ['/usr/bin/gdb', '--batch', '-x', '/opt/robot/native/diagnose.gdb', '--args', *inferior]
        if args.runtime_scheduling:
            # Debug-symbol loading is CPU-heavy: keep GDB ordinary, admit only its inferior again.
            debugger = ['/usr/bin/chrt', '--other', '--reset-on-fork', '0', *debugger]
        native['command'] = ['/usr/bin/stdbuf', '-oL', '-eL', *debugger]
        definition['read_only_mounts'].append({'source': str(args.native_gdb_script.resolve()), 'target': '/opt/robot/native/diagnose.gdb'})
        save('robot.json', definition)
    if args.native_timing_trace:
        library = root / 'native-timing.so'
        subprocess.run(['cc', '-shared', '-fPIC', '-O2', '-Wall', '-Wextra', '-Werror',
            '-o', str(library), str(Path(__file__).with_name('native_timing.c')), '-ldl'], check=True)
        definition = read(root / 'robot.json')
        definition['read_only_mounts'].append({'source': str(library), 'target': '/opt/robot/native/timing.so'})
        definition['programs'][1]['environment'] = {'LD_PRELOAD': '/opt/robot/native/timing.so', 'ARENA_NATIVE_TIMING': '1'}
        save('robot.json', definition)
    save('library.json', {'config_version': 1, 'id': 'local', 'robots': [
        {'robot': 'infantry', 'version': robot_version, 'definition': 'robot.json'}]})
    save('project.json', {'config_version': 1, 'id': 'native', 'scenes': {'dual': 'scene.json'},
        'active_scene': 'dual', 'robots': {'vehicle': {'library': 'local', 'robot': 'infantry', 'version': robot_version}}})
    save('scene.json', {'config_version': 1, 'id': 'native', 'world': str(assets / 'worlds/ordinary.wbt'),
        'robots': [{'id': name, 'robot': 'vehicle', 'translation_m': [x, y, .02],
            'programs': ['roboctrl']} for name, x, y in ([('a', -2, -2), ('b', 2, 2)] if args.robot_count<=2 else [('a',-4.5,-2.2),('b',-4.5,0),('c',-4.5,2.2),('d',4.5,-2.2),('e',4.5,0),('f',4.5,2.2)])[:args.robot_count]]})
    if crossing:
        scene=read(root / 'scene.json');scene['robots'][0]['translation_m']=crossing[:3];save('scene.json',scene)
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        port = sock.getsockname()[1]
    save('machine.json', {'config_version': 1, 'manager_bind': f'127.0.0.1:{port}',
        'scheduling': {name: {'roboctrl': {'mode': args.runtime_scheduling, 'priority': 10,
            'cpu_affinity': [allocations[i]['cpu']] if allocations else []}} for i, name in enumerate(names)} if args.runtime_scheduling else {},
        'project': 'project.json', 'libraries': {'local': 'library.json'}, 'webots': {
            'executable': '/usr/bin/webots', 'controller': str(REPO / 'target/debug/arena-webots'),
            'headless': not args.gui, 'startup_timeout_ms': 120000}})
    def api(path, data=None):
        req = urllib.request.Request(f'http://127.0.0.1:{port}/api/v1/' + path,
            data=None if data is None else json.dumps(data).encode(), headers={'Content-Type': 'application/json'})
        try:
            with urllib.request.urlopen(req, timeout=3) as response:
                return json.load(response)
        except urllib.error.HTTPError as error:
            body = error.read().decode('utf-8', errors='replace')
            try:
                detail = json.loads(body)
            except json.JSONDecodeError:
                raise RuntimeError(f'HTTP {error.code} from {path}: {body or "<empty response>"}') from None
            raise RuntimeError(f'HTTP {error.code} {detail.get("code", "api_error")}: {detail.get("message", body)}') from None
    def operation(path):
        item = api(path, {})
        def complete():
            value = api('operations/' + item['id'])
            if value['state'] == 'failed':
                raise RuntimeError(value['message'])
            return value if value['state'] == 'completed' else None
        return wait(complete, 130)
    log = (root / 'runtime.log').open('w')
    runtime = subprocess.Popen([str(REPO / 'target/debug/arena-runtime'), '--config', str(root / 'machine.json'),
        '--state-directory', str(root / 'state')], stdout=log, stderr=subprocess.STDOUT)
    result = {'passed': False, 'native_debugger': bool(args.native_gdb_script), 'native_timing_trace': args.native_timing_trace,
        'acceptance_run': not (args.native_gdb_script or args.native_timing_trace), 'evidence_directory': str(root), 'native_binary': str(binary),
        'appearance_meshes_loaded': not args.physics_only, 'desktop_gpu': args.gui, 'requested_duration_s': args.duration_seconds, 'robot_count': args.robot_count, 'definition_source': str(args.definition.resolve()) if args.definition else None, 'verified_prototype': read(root / 'robot.json')['model']['prototype'], 'native_source_changed': False, 'native_watchdog_changed': False, 'model_sha256': model['sha256']}
    run, links = None, []
    def timing_control(enabled):
        if args.native_timing_trace and run is not None:
            for name in names:
                path = run / name / 'work/native-timing.bin'
                if path.exists():
                    with path.open('r+b') as output:
                        output.seek(4)
                        output.write(struct.pack('<I', enabled))
    def timing_evidence():
        evidence = {}
        if args.native_timing_trace and run is not None:
            for name in names:
                path = run / name / 'work/native-timing.bin'
                if not path.exists():
                    continue
                raw = path.read_bytes()
                magic, _, count, size, *reads = struct.unpack_from('<4I3Q', raw)
                assert magic == 0x41525431 and size == 80 and len(raw) == 8192, 'invalid diagnostic timing ABI'
                events = []
                for i in range(max(0, count - 64), count):
                    item = struct.unpack_from('<9Q2I', raw, 40 + (i % 64) * size)
                    events.append({'sequence': i + 1, 'wall_monotonic_ns': item[0], 'clock_gap_ms': item[1] / 1e6,
                        'can_age_ms': [v / 1e6 for v in item[3:6]], 'cpu_since_can_read_ms': [v / 1e6 for v in item[6:9]],
                        'namespace_tid': item[9], 'newly_stale_mask': item[10]})
                evidence[name] = {'can_ids': ['0x205', '0x206', '0x207'], 'can_reads_observed': reads,
                    'monotonic_calls_observed': struct.unpack_from('<Q', raw, 8184)[0], 'total_events': count, 'events': events}
        return evidence
    samples, observations = [], []
    try:
        def online():
            try:
                return api('health')
            except OSError:
                return None
        wait(online, 10)
        if args.editor_x is not None:
            subprocess.run(['node', 'scripts/control-loop-start.mjs'], cwd=REPO / 'frontend', check=True,
                env={**os.environ, 'ARENA_CONTROL_URL': f'http://127.0.0.1:{port}',
                    'ARENA_CONTROL_X': str(args.editor_x), 'ARENA_CONTROL_SCREENSHOT': str(root / 'editor.png'),
                    **({'ARENA_CONTROL_EXECUTABLE': str(binary), 'ARENA_CONTROL_CONFIGURATION': next(m['source'] for m in read(root / 'robot.json')['read_only_mounts'] if m['target'] == '/opt/robot/native/config.json')} if args.editor_program else {})}, timeout=150)
        else:
            operation('scene/start')
        run = next((root / 'state/native').glob('*/webots/worlds/arena.wbt')).parents[2]
        links = [Path(p).parent for p in re.findall(r'controllerArgs \[ "([^"\n]+)"',
            (run / 'webots/worlds/arena.wbt').read_text())]
        if args.editor_x is not None:
            initial = read(links[0] / 'physical.initial.json')
            assert abs(initial['translation_m'][0] - args.editor_x) < 1e-6, 'edited X not applied to Webots'
            assert abs(initial['rotation'][0] - math.cos(.2)) < 1e-6, 'edited yaw not applied to Webots'
            result['editor_initial_pose'] = initial

        def observe_processes():
            owned = {runtime.pid}
            pending = [runtime.pid]
            renderer_libraries = []
            native_affinities = []
            native_pids = []
            while pending:
                parent = pending.pop()
                try:
                    children = {int(pid) for task in Path(f'/proc/{parent}/task').iterdir()
                        for pid in (task / 'children').read_text().split()}
                except OSError:
                    continue
                for pid in children:
                    if pid not in owned:
                        owned.add(pid)
                        pending.append(pid)
            for pid in owned:
                try:
                    comm = Path(f'/proc/{pid}/comm').read_text().strip()
                    if comm in ['roboctrl', 'gkd-roboctrl'] or (comm == 'executable' and b'/opt/robot/programs/roboctrl/executable' in Path(f'/proc/{pid}/cmdline').read_bytes()):
                        native_affinities.append(sorted(os.sched_getaffinity(pid)))
                        native_pids.append(pid)
                    if comm == 'webots-bin':
                        renderer_libraries = sorted({line.split('/')[-1] for line in Path(f'/proc/{pid}/maps').read_text().splitlines()
                            if any(name in line for name in ['libnvidia-glcore', 'libGLX_nvidia', 'libgallium', 'swrast_dri', 'iris_dri'])})
                except OSError:
                    pass
            return native_pids, native_affinities, renderer_libraries
        def native_online():
            observed = observe_processes()
            return observed if len(observed[0]) == args.robot_count else None
        native_pids, native_affinities, renderer_libraries = wait(native_online, 20)
        native_scheduling = []
        for pid in native_pids:
            if args.native_realtime:
                # Bounded per-process budget; never change host-wide scheduling settings.
                _, hard = resource.prlimit(pid, resource.RLIMIT_RTTIME)
                budget = 200000 if hard == resource.RLIM_INFINITY else min(hard, 200000)
                assert budget > 0, 'native realtime budget is zero'
                resource.prlimit(pid, resource.RLIMIT_RTTIME, (budget, budget))
                subprocess.run(['gdbus', 'call', '--system', '--dest', 'org.freedesktop.RealtimeKit1',
                    '--object-path', '/org/freedesktop/RealtimeKit1', '--method',
                    'org.freedesktop.RealtimeKit1.MakeThreadRealtimeWithPID', str(pid), str(pid), '10'],
                    capture_output=True, text=True, timeout=3, check=True)
                assert os.sched_getscheduler(pid) & ~os.SCHED_RESET_ON_FORK == os.SCHED_RR
            native_scheduling.append({'policy': os.sched_getscheduler(pid),
                'priority': os.sched_getparam(pid).sched_priority})
        assert len(native_scheduling) == args.robot_count, 'native scheduling observation missing'
        result['native_scheduling'] = native_scheduling
        result['native_realtime_requested'] = args.native_realtime
        result['runtime_scheduling_requested'] = args.runtime_scheduling
        result['physical_core_allocations'] = allocations
        if args.runtime_scheduling:
            programs = api('status')['scene']['robots']
            result['runtime_scheduling'] = [next(p['scheduling'] for p in robot['programs'] if p['id'] == 'roboctrl') for robot in programs]
            assert all(s['requested'] == args.runtime_scheduling for s in result['runtime_scheduling'])
            if args.runtime_scheduling == 'realtime':
                assert all(s['realtime'] and s['priority'] == 10 and s['degraded_reason'] is None for s in result['runtime_scheduling'])
                assert all(s['policy'] & ~os.SCHED_RESET_ON_FORK == os.SCHED_RR and s['priority'] == 10 for s in native_scheduling)
            if allocations:
                expected = sorted([[item['cpu']] for item in allocations])
                assert sorted(s['cpu_affinity'] for s in result['runtime_scheduling']) == expected
                assert sorted(native_affinities) == expected
        result['renderer_libraries'] = renderer_libraries
        result['observed_native_affinities'] = sorted(native_affinities)
        result['robot_version'] = robot_version
        result['generated_world'] = (run / 'webots/worlds/arena.wbt').read_text()
        contacts = read(run / 'webots/plugins/physics/arena_contacts/status.json')
        assert contacts == {'ready': True, 'wheels': 4 * args.robot_count, 'expected': 4 * args.robot_count}
        time.sleep(.8)
        before = [read(p / 'physical.json') for p in links]
        def native_telemetry_ready():
            rows = [read(run / name / 'work/telemetry.json') for name in names]
            return all(0 < row.get('state_sample_ns', 0) and
                time.monotonic_ns() - row['state_sample_ns'] < 250_000_000 for row in rows)
        wait(native_telemetry_ready, 20)
        if args.native_gdb_script:
            assert all('ARENA_NATIVE_BREAKPOINT_READY' in (run / name / 'logs/roboctrl.1.stdout.log').read_text()
                for name in names), 'native diagnostic breakpoint was not installed after exec'
        idle_started=time.monotonic()
        idle_observations=[]
        while time.monotonic()-idle_started<args.idle_seconds:
            live=api('status')['scene']
            assert live['physics_running'] and all(r['devices_ready'] and r['programs_running'] for r in live['robots']), 'six-robot idle readiness lost'
            rows=[read(run/name/'work/telemetry.json') for name in names]
            assert all(time.monotonic_ns()-r.get('state_sample_ns',0)<250_000_000 for r in rows), 'idle native telemetry stale'
            idle_observations.append({'elapsed_s':time.monotonic()-idle_started,'states':[r['values'].get('robot.state') for r in rows]})
            time.sleep(.2)
        result['idle_duration_s']=time.monotonic()-idle_started
        result['idle_observations']=idle_observations
        result['namespace_isolation']=api('status')['scene']['robots']
        leases = {name: api(f'robots/{name}/remotes/operator', {'action': 'claim'})['lease'] for name in names}
        sequence = 0
        def send(inputs, duration):
            nonlocal sequence
            assert len(inputs)==len(names), 'each robot must receive an explicit input'
            end = time.monotonic() + duration
            while time.monotonic() < end:
                sequence += 1
                for name, values in zip(names, inputs):
                    api(f'robots/{name}/remotes/operator', {'action': 'send', 'lease': leases[name],
                        'sequence': sequence, 'values': values})
                time.sleep(.02)
        neutral = [0,0,0,0,0,2,2,0,0,0,0,0,0]
        arm = neutral.copy()
        arm[4] = -660
        # Explicit operator gesture, never inserted by the platform or remote serializer.
        send([neutral]*len(names), .2)
        send([arm]*len(names), .3)
        init_deadline = time.monotonic() + 20
        while True:
            send([neutral]*len(names), .1)
            states = [read(run / name / 'work/telemetry.json').get('values', {}).get('robot.state') for name in names]
            if states == [2] * args.robot_count:
                break
            if time.monotonic() > init_deadline:
                raise RuntimeError('native initialization did not complete: ' + str(states))
        active_inputs=[]
        for i in range(len(names)):
            active=neutral.copy();active[3]=220*(-1 if i%2 else 1);active[0]=120*(-1 if i%2 else 1);active_inputs.append(active)
        before = [read(p / 'physical.json') for p in links]
        samples = []
        operator_rearm_frames = dict.fromkeys(names, 0)
        finished = dict.fromkeys(names, False)
        if args.native_timing_trace:
            assert all(all(item['can_reads_observed']) for item in timing_evidence().values()), 'native CAN reads were not observed'
            assert all(item['monotonic_calls_observed'] > 0 for item in timing_evidence().values()), 'native monotonic clock was not observed'
            assert len(timing_evidence()) == args.robot_count, 'native timing observer missing'
            timing_control(1)
        motion_started = time.monotonic()
        motion_until = motion_started + args.duration_seconds
        observations = []
        iterations = 0
        hold_until = motion_started + args.hold_neutral_seconds
        while iterations < 160 or ((args.duration_seconds or args.hold_neutral_seconds) and time.monotonic() < (motion_until if args.duration_seconds else hold_until)):
            iterations += 1
            inputs = []
            pitch_errors = []
            for name, active in zip(names, active_inputs):
                telemetry = read(run / name / 'work/telemetry.json')
                state = telemetry.get('values', {}).get('robot.state', 0)
                # This bounded test operator explicitly retries the real unlock gesture.
                # The platform never rearms or changes NoForce/watchdog behavior.
                if args.duration_seconds or args.hold_neutral_seconds:
                    if time.monotonic_ns() - telemetry.get('state_sample_ns', 0) > 250_000_000:
                        raise RuntimeError('native state telemetry expired: ' + name)
                    if state != 2:
                        raise RuntimeError(f'non-operational native state during sustained motion: {name}={state}')
                    measured = telemetry['values']
                    pitch_error = abs(math.remainder(measured['gimbal.pitch.measured'] - measured['gimbal.pitch.target'], 2 * math.pi))
                    assert pitch_error < .1, 'gimbal stopped tracking pitch: ' + name
                    pitch_errors.append(pitch_error)
                    values = neutral.copy()
                    if args.duration_seconds:
                        values[3] = (60 if int(time.monotonic() - motion_started) % 2 == 0 else -60) * (1 if names.index(name)%2==0 else -1)
                        if args.editor_x is not None:
                            values[1] = 60 if int(time.monotonic() - motion_started) % 4 < 2 else -60
                        if crossing:
                            values=neutral.copy();values[3]=-60*crossing[3]
                    inputs.append(values)
                elif finished[name]:
                    inputs.append(neutral)
                elif state == 0:
                    inputs.append(arm)
                    operator_rearm_frames[name] += 1
                elif state == 1:
                    inputs.append(neutral)
                else:
                    inputs.append(active)
            send(inputs, .025)
            current = [read(p / 'physical.json') for p in links]
            samples.append(current)
            observations.append({'elapsed_s': time.monotonic() - motion_started,
                'states': [read(run / name / 'work/telemetry.json').get('values', {}).get('robot.state') for name in names],
                'positions_m': [item.get('position_m') for item in current], 'pitch_errors_rad': pitch_errors})
            if args.duration_seconds or args.hold_neutral_seconds:
                assert observations[-1]['states'] == [2] * args.robot_count, 'native state changed during input delivery'
                for item in current:
                    if abs(item['joints']['gimbal_fold']['position_rad']) >= .08:
                        if args.native_gdb_script:
                            # Diagnosis must reach the native rejection, even if physical
                            # drift precedes it. Such runs are never acceptance evidence.
                            result.setdefault('first_fold_deviation_s', time.monotonic() - motion_started)
                        else:
                            raise AssertionError('folding stage left deployed position')
                    # physical.json is a 20 Hz diagnostic; Worker separately enforces 50 ms source expiry.
                    assert time.monotonic_ns() - item['sample_monotonic_ns'] < 150_000_000, 'physical diagnostic stopped updating'
                live = api('status')['scene']
                assert live['physics_running'] and all(r['devices_ready'] and r['programs_running'] for r in live['robots']), 'runtime lost physical/program readiness'
                elapsed = time.monotonic() - motion_started
                if args.duration_seconds and elapsed > 5:
                    window = [row for row in observations if row['elapsed_s'] >= elapsed - 5]
                    for i, name in enumerate(names):
                        anchor = window[0]['positions_m'][i][:2]
                        assert max(math.dist(anchor, row['positions_m'][i][:2]) for row in window) > .03, 'no sustained physical motion: ' + name
            for i, name in enumerate(names):
                force = max(abs(s[i]['commands'].get('wheel_fl', {}).get('value', 0)) for s in samples)
                if force > .01 and math.dist(before[i]['position_m'][:2], current[i]['position_m'][:2]) > .1:
                    finished[name] = True
            if crossing and crossing[3]*(current[0]['position_m'][1]-crossing[4])>0:
                break
            if args.duration_seconds or args.hold_neutral_seconds:
                if time.monotonic() >= motion_until:
                    if args.duration_seconds or time.monotonic() >= hold_until:
                        break
            elif all(finished.values()):
                break
        motion_finished = time.monotonic()
        timing_control(0)
        for name in names:
            api(f'robots/{name}/remotes/operator', {'action': 'release', 'lease': leases[name]})
        after = [read(p / 'physical.json') for p in links]
        def released():
            states = [read(run / name / 'work/telemetry.json').get('values', {}).get('robot.state') for name in names]
            physics = [read(p / 'physical.json') for p in links]
            return states == [0] * args.robot_count and all(command['value'] == 0 for item in physics for joint, command in item.get('commands', {}).items() if joint.startswith('wheel_'))
        wait(released, 3)
        expired = [read(p / 'physical.json') for p in links]
        released_telemetry = [read(run / name / 'work/telemetry.json') for name in names]
        assert all(item['values']['robot.state'] == 0 for item in released_telemetry), 'native program did not enter NoForce after input release'
        assert all(command['value'] == 0 for item in expired for joint,command in item['commands'].items() if joint.startswith('wheel_'))
        status = api('status')
        assert all(r['programs_running'] and r['devices_ready'] for r in status['scene']['robots'])
        distances = [math.dist(old['position_m'][:2], new['position_m'][:2]) for old,new in zip(before,after)]
        maxima = [max(abs(s[i]['commands'].get('wheel_fl', {}).get('value', 0)) for s in samples) for i in range(args.robot_count)]
        # Distinguish process running, command output, joint motion and true body displacement.
        result.update(sustained_duration_s=motion_finished - motion_started, neutral_hold_requested_s=args.hold_neutral_seconds, observations=observations,
            worlds=1, robots=args.robot_count, contacts=contacts, before=before, after=after,
            displacement_m=distances, max_wheel_torque_nm=maxima, samples=samples, native_input_release_no_force=True, expired=expired,
            physical_equivalence=read(assets / 'physical-equivalence.json') if args.physics_only else None,
            operator_rearm_frames=operator_rearm_frames, telemetry=[read(run / name / 'work/telemetry.json') for name in names])
        assert args.hold_neutral_seconds or all(value > .01 for value in maxima), 'native programs never applied wheel force'
        excursions = [max(math.dist(before[i]['position_m'][:2], row[i]['position_m'][:2]) for row in samples) for i in range(args.robot_count)]
        result['excursion_m'] = excursions
        assert args.hold_neutral_seconds or all(value > .03 for value in excursions), 'no verified chassis displacement'
        if args.editor_x is not None:
            span = max(row[0]['joints']['gimbal_pitch']['position_rad'] for row in samples) - min(row[0]['joints']['gimbal_pitch']['position_rad'] for row in samples)
            result['gimbal_pitch_span_rad'] = span
            assert span > .02, 'no verified gimbal pitch response'

        if crossing:
            end_position=after[0]['position_m']
            result['crossing']={'region':args.crossing,'start':crossing[:3],'target_y':crossing[4],'end_position':end_position}
            assert crossing[3]*(end_position[1]-crossing[4])>0, 'robot did not cross the thin-floor boundary'
            assert abs(end_position[0]-crossing[0])<.5, 'robot left the intended crossing corridor'
        operation('scene/stop')
        result['passed'] = True
    finally:
        timing_control(0)
        if args.native_gdb_script and sys.exception() is not None:
            time.sleep(3)  # Let failure-only debugger diagnostics flush; never acceptance timing.
        result['samples'] = samples
        result['observations'] = observations
        if sys.exception() is not None:
            result['failure'] = str(sys.exception())
        try:
            result['last_status'] = api('status')
            if run is not None:
                result['last_telemetry'] = [read(run / name / 'work/telemetry.json') for name in names]
            result['last_physical'] = [read(p / 'physical.json') for p in links]
        except OSError:
            pass
        runtime.terminate()
        try:
            runtime.wait(timeout=10)
        except subprocess.TimeoutExpired:
            runtime.kill()
            runtime.wait()
        log.close()
        result['native_timing'] = timing_evidence()
        save('report.json', result)
    print(json.dumps({key: result[key] for key in ['passed','evidence_directory','displacement_m','max_wheel_torque_nm','contacts']}, indent=2))


if __name__ == '__main__':
    main()
