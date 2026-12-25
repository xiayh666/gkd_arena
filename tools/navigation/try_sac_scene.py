#!/usr/bin/env python3
"""Bounded SAC test through the public mission API; never uses manual RC."""
import argparse
import json
import math
from pathlib import Path
import time
import urllib.request
import numpy as np
from scipy.spatial.transform import Rotation


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--seconds', type=float, default=35)
    parser.add_argument('--speed', type=float, default=.5)
    parser.add_argument('--goal-world', type=float, nargs=2, help='Scene XY goal; requires a fresh scene at its initial pose')
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[2]

    def api(path, data=None):
        request = urllib.request.Request('http://127.0.0.1:17900/api/v1/'+path,
            data=None if data is None else json.dumps(data).encode(), headers={'Content-Type': 'application/json'})
        return json.load(urllib.request.urlopen(request, timeout=5))

    def view():
        return api('robots/sentry-1/navigation')

    v = view()
    s = v['snapshot']
    p = s.get('planning') or {}
    if s['state'] != 'tracking' or p.get('sampling') != 'sac_mecanum_pretrained':
        raise RuntimeError('SAC scene is not ready')
    if p.get('mission_id') and p['state'] != 'idle':
        raise RuntimeError('Another mission exists; refusing to replace it')
    config = json.loads((root/'doc/route-mppi/pre-timing-restart-task.json').read_text())['config']
    config['max_speed'] = args.speed
    start = s['position_m'][:2]
    calibration = None
    if args.goal_world is not None:
        if math.hypot(*start) > .05:
            raise RuntimeError('Restart the scene before calibrating scene-to-LIO coordinates')
        scene = api('project/scenes/navigation-denoise')['document']
        robot = next(r for r in scene['robots'] if r['id'] == 'sentry-1')
        field = root/'assets/simulation/infantry/1.0.2/assets/field/dd526f5a53200a0a8cb1/field.json'
        bounds = json.loads(field.read_text())['bounds_world_m']
        # This is a test-target validity check, not runtime obstacle inflation.
        inset = max(.5, config['radius'])
        if not all(bounds[0][i]+inset <= args.goal_world[i] <= bounds[1][i]-inset for i in range(2)):
            raise RuntimeError('Test goal lies outside the field interior')
        if any(o['geometry']['kind'] == 'box' and abs(args.goal_world[0]-o['translation_m'][0]) <= o['geometry']['size_m'][0]/2+config['radius']
               and abs(args.goal_world[1]-o['translation_m'][1]) <= o['geometry']['size_m'][1]/2+config['radius']
               for o in scene.get('objects', [])):
            raise RuntimeError('Test goal overlaps a scene box')
        native = json.loads(Path('/home/arena/gkd/GKD.RoboNav/configs/sentry.json').read_text())
        body = Rotation.from_quat(s['orientation_xyzw']) * Rotation.from_rotvec(native['mount_rotation']).inv()
        yaw = math.atan2(body.as_matrix()[1, 0], body.as_matrix()[0, 0])-robot['yaw_rad']
        turn = np.array([[math.cos(yaw), -math.sin(yaw)], [math.sin(yaw), math.cos(yaw)]])
        target = np.asarray(start)+turn@(np.asarray(args.goal_world)-robot['translation_m'][:2])
        calibration = {'initial_lio_xy': start, 'initial_scene_xy': robot['translation_m'][:2],
                       'world_to_lio_yaw': yaw, 'goal_world': args.goal_world, 'bounds_world': bounds}
        route = [start, target.tolist()]
    else:
        raise RuntimeError('Specify --goal-world after restarting the scene; unchecked LIO deltas are disabled')
    request = {k: s[k] for k in ['generation', 'source_epoch', 'resets']}
    request.update(runtime_generation=v['runtime_generation'], enabled=True, route=route, config=config)
    response = api('robots/sentry-1/navigation/mission', request)
    owned = response['id']
    report = {'mission_id': owned, 'route': route, 'config': config, 'calibration': calibration, 'samples': [], 'cleanup': None}
    print(json.dumps({'mission_id': owned, 'route': route}), flush=True)
    deadline = time.monotonic()+args.seconds
    started = time.monotonic()
    last_sequence = None
    try:
        while time.monotonic() < deadline:
            snapshot = view().get('snapshot')
            if snapshot and snapshot.get('sequence') != last_sequence:
                plan = snapshot.get('planning') or {}
                if plan.get('mission_id') and plan['mission_id'] != owned:
                    report['interrupted'] = 'foreign_mission'
                    break
                last_sequence = snapshot['sequence']
                row = {'wall_s': time.monotonic()-started, **{k: snapshot.get(k) for k in ['state', 'sequence', 'time_ns', 'resets', 'position_m']},
                       'planning': {k: plan.get(k) for k in ['state', 'reason', 'command_world', 'compute_ms', 'sampling', 'remaining_distance', 'control_link', 'local_goal']}}
                report['samples'].append(row)
                if len(report['samples']) % 20 == 0:
                    print(json.dumps(row), flush=True)
                if plan.get('state') == 'reached':
                    break
            time.sleep(.15)
    finally:
        current = view()
        plan = (current.get('snapshot') or {}).get('planning') or {}
        # Do not cancel another operator's replacement mission.
        if plan.get('mission_id') == owned:
            api('robots/sentry-1/navigation/mission', {**request, 'enabled': False})
            report['cleanup'] = 'cancelled_owned_mission'
        else:
            report['cleanup'] = 'skipped_foreign_or_missing_mission'
        rows = report['samples']
        positions = [row['position_m'][:2] for row in rows if row.get('position_m')]
        report['summary'] = {
            'reached': any(row['planning']['state'] == 'reached' for row in rows),
            'maximum_displacement_m': max((math.dist(start, p) for p in positions), default=0),
            'final_goal_error_m': math.dist(positions[-1], route[-1]) if positions else None,
            'control_sources': sorted({row['planning']['control_link']['control_source'] for row in rows if row['planning'].get('control_link')}),
            'native_states': sorted({row['planning']['control_link']['robot_state'] for row in rows if row['planning'].get('control_link')}),
            'enabled_samples': sum(bool((row['planning'].get('control_link') or {}).get('command_enabled')) for row in rows),
            'reasons': {reason: sum(row['planning']['reason'] == reason for row in rows) for reason in {row['planning']['reason'] for row in rows}},
            'mean_compute_ms': sum(row['planning']['compute_ms'] or 0 for row in rows)/max(1, sum(row['planning']['compute_ms'] is not None for row in rows)),
        }
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(json.dumps(report, indent=2)+'\n')
        print(json.dumps(report['summary'], indent=2))


if __name__ == '__main__':
    main()
