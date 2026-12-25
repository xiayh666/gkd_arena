#!/usr/bin/env python3
"""Real SceneRuntime + Webots dual robot lifecycle. Writes only fresh private test state."""
import json
import math
import os
from pathlib import Path
import re
import signal
import socket
import subprocess
import tempfile
import time
import urllib.request

REPO = Path(__file__).resolve().parents[2]
ASSETS = Path(__file__).resolve().parent / 'assets'


def wait(predicate, timeout=60):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        value = predicate()
        if value:
            return value
        time.sleep(.025)
    raise RuntimeError('timed out waiting for verification condition')


def read(path):
    try:
        return json.loads(path.read_text())
    except (FileNotFoundError, json.JSONDecodeError):
        return {}


def main():
    root = Path(tempfile.mkdtemp(prefix='arena-lifecycle-'))
    print('Evidence:', root, flush=True)
    worlds = root / 'project/worlds'
    worlds.mkdir(parents=True)
    (worlds / 'empty.wbt').write_text((ASSETS / 'empty.wbt').read_text())
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        port = sock.getsockname()[1]
    def save(name, data):
        (root / name).write_text(json.dumps(data))
    save('platform.json', {'config_version': 1, 'manager_bind': f'127.0.0.1:{port}',
        'scheduling': {name: {'control': {'mode': 'normal'}} for name in ['a', 'b']},
        'scene': 'scene.json', 'webots': {'executable': '/usr/bin/webots',
        'controller': str(REPO / 'target/debug/arena-webots'), 'headless': True}})
    save('scene.json', {'config_version': 1, 'id': 'lifecycle',
        'world': 'project/worlds/empty.wbt', 'robots': [
            {'id': name, 'definition': name + '.json', 'translation_m': [x, 0, 0]}
            for name, x in [('a', -1), ('b', 1)]]})
    for name, direction in [('a', 1), ('b', -1)]:
        save(name + '.json', {'config_version': 1, 'id': 'axis-' + name,
            'model': {'prototype': str(ASSETS / 'AxisRig.proto')}, 'can_buses': ['can0'],
            'serial_ports': ['imu'], 'programs': [{'id': 'control', 'critical': True,
                'command': ['/usr/bin/python3', '/opt/robot/fixtures/can_program.py'],
                'environment': {'DIRECTION': str(direction), 'PROTOCOL': 'A0' if name == 'b' else 'DJI'}, 'ready_file': '/work/ready'}],
            'read_only_mounts': [{'source': str(ASSETS), 'target': '/opt/robot/fixtures'}],
            'hardware': {'devices': {'schema_version': 1, 'joints': ['axis'],
                'motors': [{'name': 'axis', 'model': 'M9025' if name == 'b' else 'DJI_GM6020', 'bus': 'can0', 'id': 1,
                    'joint': 'axis', 'protocol_config': {'speed_rad_per_count': .01} if name == 'b' else {}}], 'command_timeout_ms': 50, 'sample_timeout_ms': 50},
                'imus': [{'name': 'gimbal', 'orientation_device': 'gimbal_imu',
                    'gyro_device': 'gimbal_gyro', 'serial_port': 'imu'}], 'remotes': [{'name': 'pad', 'serial_port': 'imu'}]}})
    def api(path, data=None):
        request = urllib.request.Request(f'http://127.0.0.1:{port}/api/v1/' + path,
            data=None if data is None else json.dumps(data).encode(),
            headers={'Content-Type': 'application/json'})
        with urllib.request.urlopen(request, timeout=3) as response:
            return json.load(response)
    def operation(path):
        item = api(path, {})
        def complete():
            value = api('operations/' + item['id'])
            if value['state'] == 'failed':
                raise RuntimeError(value['message'])
            return value if value['state'] == 'completed' else None
        return wait(complete)
    log = (root / 'runtime.log').open('w')
    runtime = subprocess.Popen([str(REPO / 'target/debug/arena-runtime'), '--config',
        str(root / 'platform.json'), '--state-directory', str(root / 'state')],
        stdout=log, stderr=subprocess.STDOUT)
    result = {'passed': False, 'evidence_directory': str(root)}
    try:
        def online():
            try:
                return api('health')
            except OSError:
                return None
        wait(online, 10)
        operation('scene/start')
        state = api('status')['scene']
        assert state['phase'] == 'running' and state['physics_running']
        assert all(r['devices_ready'] and r['programs_running'] for r in state['robots'])
        assert all(r['programs'][0]['scheduling']['requested'] == 'normal' for r in state['robots'])
        result['production_scheduling_admission'] = True
        run = next((root / 'state/lifecycle').glob('*/webots/worlds/arena.wbt')).parents[2]
        # Generated world gives only fixture-owned paths; never read controller credentials.
        world = (run / 'webots/worlds/arena.wbt').read_text()
        links = [Path(p).parent for p in re.findall(r'controllerArgs \[ "([^"\n]+)"', world)]
        time.sleep(.8)
        samples = {name: read(run / name / 'work/sample.json') for name in ['a', 'b']}
        physical = [read(p / 'physical.json') for p in links]
        for sample in samples.values():
            assert sample['feedback'] > 100 and sample['imu'] > 100 and sample['encoders'] > 10
        assert samples['a']['network_namespace'] != samples['b']['network_namespace']
        assert physical[0]['joints']['axis']['position_rad'] > .05
        assert physical[1]['joints']['axis']['position_rad'] < -.05
        assert math.isclose(physical[1]['commands']['axis']['value'], -3 * 8192 / 32767, rel_tol=1e-8), 'same-ID feedback loop overwrote native command'
        # Only this fixture's Worker, matched by its isolated network namespace, is paused.
        workers = []
        for proc in Path('/proc').iterdir():
            if proc.name.isdigit():
                try:
                    if (proc / 'comm').read_text().strip() == 'worker' and os.readlink(proc / 'ns/net') == samples['a']['network_namespace']:
                        workers.append(int(proc.name))
                except OSError:
                    pass
        assert len(workers) == 1
        paused_at = time.time_ns()
        os.kill(workers[0], signal.SIGSTOP)
        try:
            time.sleep(.032)
        finally:
            resumed_at = time.time_ns()
            os.kill(workers[0], signal.SIGCONT)
        time.sleep(.08)
        received = read(run / 'a/work/sample.json')['recent_feedback_wall_ns']
        during_pause = [stamp for stamp in received if paused_at + 6_000_000 < stamp < resumed_at]
        assert during_pause, 'kernel cyclic feedback stopped with userspace relay'
        assert not any(paused_at + 25_000_000 < stamp < resumed_at for stamp in received), 'frozen relay renewed kernel feedback lease'
        assert all(r['devices_ready'] and r['programs_running'] for r in api('status')['scene']['robots'])
        endpoint = 'robots/a/remotes/pad'
        lease = api(endpoint, {'action': 'claim'})['lease']
        values = [123, -234, 0, 0, 0, 2, 2, 0, 0, 0, 0, 0, 0]
        api(endpoint, {'action': 'send', 'lease': lease, 'sequence': 1, 'values': values})
        wait(lambda: read(run / 'a/work/sample.json').get('last_remote') == values, 2)
        def rejected(body):
            try:
                api(endpoint, body)
            except urllib.error.HTTPError as error:
                assert error.code == 409
                return
            raise AssertionError('invalid input was accepted')
        rejected({'action': 'claim'})
        rejected({'action': 'send', 'lease': lease, 'sequence': 1, 'values': values})
        time.sleep(.18)
        count = read(run / 'a/work/sample.json')['remote_frames']
        time.sleep(.12)
        assert read(run / 'a/work/sample.json')['remote_frames'] == count
        api(endpoint, {'action': 'release', 'lease': lease})
        rejected({'action': 'send', 'lease': lease, 'sequence': 2, 'values': values})
        cli = subprocess.run([str(REPO / 'target/debug/arena'), 'remote', '--url',
            f'http://127.0.0.1:{port}', '--robot', 'a', '--receiver', 'pad', '--values',
            json.dumps(values), '--duration-ms', '120'], capture_output=True, text=True, check=True, timeout=5)
        assert json.loads(cli.stdout)['released']
        lease = api(endpoint, {'action': 'claim'})['lease']
        operation('robots/a/programs/control/stop')
        rejected({'action': 'send', 'lease': lease, 'sequence': 3, 'values': values})
        wait(lambda: read(links[0] / 'physical.json').get('commands', {}).get('axis') ==
            {'mode': 'torque', 'value': 0.0}, 3)
        assert api('status')['scene']['robots'][1]['programs_running']
        operation('robots/a/programs/control/start')
        # Revoke one physical channel without disturbing its shared world or the other robot.
        controllers = []
        for proc in Path('/proc').iterdir():
            if proc.name.isdigit():
                try:
                    args = (proc / 'cmdline').read_bytes().split(b'\0')
                    if str(links[0] / 'controller.json').encode() in args:
                        controllers.append(int(proc.name))
                except OSError:
                    pass
        assert len(controllers) == 1
        os.kill(controllers[0], signal.SIGKILL)
        def local_failure():
            robots = api('status')['scene']['robots']
            return robots if robots[0]['phase'] == 'failed' else None
        failed = wait(local_failure, 4)
        assert not failed[0]['programs_running'] and failed[1]['programs_running']
        assert api('status')['scene']['phase'] == 'running'
        # The namespace relay's cached frames retain source age when only physics is frozen.
        physics = []
        for proc in Path('/proc').iterdir():
            if proc.name.isdigit():
                try:
                    if (proc / 'exe').resolve().name == 'webots-bin' and str(run / 'webots/worlds/arena.wbt').encode() in (proc / 'cmdline').read_bytes().split(b'\0'):
                        physics.append(int(proc.name))
                except OSError:
                    pass
        assert len(physics) == 1
        os.kill(physics[0], signal.SIGSTOP)
        try:
            wait(lambda: all(not r['devices_ready'] and not r['programs_running']
                for r in api('status')['scene']['robots']), 4)
            assert not api('status')['scene']['physics_running']
        finally:
            os.kill(physics[0], signal.SIGCONT)
        # Terminate only this fixture's owned world guard, found by command argument.
        children = []
        for proc in Path('/proc').iterdir():
            if proc.name.isdigit():
                try:
                    args = (proc / 'cmdline').read_bytes().split(b'\0')
                    if str(run / 'webots/worlds/arena.wbt').encode() in args:
                        children.append(int(proc.name))
                except OSError:
                    pass
        assert children
        for pid in children:
            try:
                os.kill(pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
        wait(lambda: api('status')['scene']['phase'] == 'failed', 5)
        wait(lambda: not any(r['programs_running'] for r in api('status')['scene']['robots']), 5)
        operation('scene/stop')
        assert api('status')['scene']['phase'] == 'stopped'
        operation('scene/start')
        # Save exactly this runtime's descendants, then verify SIGKILL cannot orphan a world/program.
        parents = {}
        for proc in Path('/proc').iterdir():
            if proc.name.isdigit():
                try:
                    stat = (proc / 'stat').read_text().rsplit(')', 1)[1].split()
                    parents[int(proc.name)] = int(stat[1])
                except (OSError, ValueError):
                    pass
        owned = {runtime.pid}
        while True:
            expanded = owned | {pid for pid, parent in parents.items() if parent in owned}
            if expanded == owned:
                break
            owned = expanded
        assert len(owned) > 8
        runtime.kill()
        runtime.wait(timeout=3)
        def reclaimed():
            for pid in owned - {runtime.pid}:
                try:
                    state = Path(f'/proc/{pid}/stat').read_text().rsplit(')', 1)[1].split()[0]
                    if state != 'Z':
                        return False
                except FileNotFoundError:
                    pass
            return True
        wait(reclaimed, 5)
        result.update(passed=True, manager_sigkill_reclaims_world_and_robots=True,
            reclaimed_descendants=len(owned)-1, world_count=1, robots=2, samples={name: {k: v for k, v in sample.items() if k != 'recent_feedback_wall_ns'} for name, sample in samples.items()},
            kernel_feedback_survives_relay_pause=True, kernel_lease_expires_without_relay=True, frames_during_relay_pause=len(during_pause), aliased_can_protocol_preserves_commands=True,
            physical=physical, isolated_namespaces=True, program_stop_revokes_force=True, remote_lease_and_expiry=True, cli_remote=True,
            local_device_failure_isolated=True, source_expiry_stops_cached_feedback=True, world_exit_stops_all=True)
    finally:
        runtime.terminate()
        try:
            runtime.wait(timeout=10)
        except subprocess.TimeoutExpired:
            runtime.kill()
            runtime.wait()
        log.close()
        save('report.json', result)
    print(json.dumps(result, indent=2))


if __name__ == '__main__':
    main()
