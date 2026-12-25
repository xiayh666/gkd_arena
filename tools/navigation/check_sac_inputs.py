#!/usr/bin/env python3
"""Compare adapter observations with the pinned upstream observation methods."""
import ast
import hashlib
import json
import math
from pathlib import Path
import sys
import urllib.request

import numpy as np

ROBONAV = Path('/home/arena/gkd/GKD.RoboNav')
sys.path.insert(0, str(ROBONAV/'tools'))
from route_sac import SACPlanner, Policy, rotation
from route_mppi import Config
from test_route_sac import inputs, advance, ConstantPolicy


def main():
    url = 'https://raw.githubusercontent.com/Rishikesh0523/DRL_Robotics_SAC_PPO/2aa8772cf03655660391f303cf17ddf480f1d861/nav2d/env.py'
    source = urllib.request.urlopen(url, timeout=20).read()
    tree = ast.parse(source)
    env = next(n for n in tree.body if isinstance(n, ast.ClassDef) and n.name == 'Nav2DEnv')
    # Execute only the three reviewed, pure observation methods, not environment
    # constructors, imports, training code or serialized model metadata.
    methods = [n for n in env.body if isinstance(n, ast.FunctionDef) and n.name in ('wrap', 'goal_polar', '_obs')]
    reference = ast.Module(body=[ast.ClassDef(name='Reference', bases=[], keywords=[], body=methods, decorator_list=[])], type_ignores=[])
    scope = {'np': np, 'math': math, 'Tuple': tuple}
    exec(compile(ast.fix_missing_locations(reference), url, 'exec'), scope)
    Reference = scope['Reference']
    records = []
    for initial_yaw, turn_rate, previous_command in [(0., 1., [.4, 0., 1.]), (.7, -1., [.2, -.3, -1.]), (-2., .5, [-.2, .1, .5])]:
        frame, mission = inputs()
        frame['orientation_xyzw'] = [0., 0., math.sin(initial_yaw/2), math.cos(initial_yaw/2)]
        policy = ConstantPolicy()
        planner = SACPlanner(Config(), policy=policy)
        planner.plan(frame, mission)
        advance(frame)
        frame.update(applied_command_world=(rotation(initial_yaw) @ np.array(previous_command[:2])).tolist(),
                     applied_policy_command=previous_command, applied_policy_turn_rate=turn_rate)
        planner.plan(frame, mission)
        observation = np.asarray(policy.observation, dtype=np.float32)
        upstream = Reference()
        upstream.cfg = {'vel_obs': 'command', 'lidar_max': 10.}
        upstream.pos = np.asarray(frame['position_m'][:2])
        upstream.goal = np.asarray(mission['route'][planner.waypoint_index])
        upstream.yaw = planner.virtual_yaw
        upstream.prev_action = np.asarray(previous_command)
        expected = upstream._obs(observation[:10])
        error = float(np.max(np.abs(observation-expected)))
        if error > 1e-6:
            raise AssertionError(f'upstream observation mismatch: {error}')
        records.append({'initial_yaw': initial_yaw, 'virtual_yaw': planner.virtual_yaw,
                        'previous_command': previous_command, 'max_abs_error': error,
                        'observation': observation.tolist()})
    policy = Policy()
    original = np.array([2.]*10+[1.5, .2, .4, 0., 1., .4], dtype=np.float32)
    legacy = original.copy()
    legacy[12:14] = rotation(.1).T @ original[12:14]
    result = {'reference_url': url, 'source_sha256': hashlib.sha256(source).hexdigest(),
              'comparison': 'Upstream goal/command observation assembly; shared synthetic scan sectors. Does not validate real sensor-to-raster equivalence or virtual-frame dynamics.',
              'cases': records, 'regression_example': {'expected_previous_command': original[12:].tolist(),
                  'old_incorrect_values': legacy[12:].tolist(), 'correct_actor_action': policy.predict(original).tolist(),
                  'old_actor_action': policy.predict(legacy).tolist()}}
    destination = Path(__file__).resolve().parents[2]/'doc/navigation-sac/input-verification.json'
    destination.write_text(json.dumps(result, indent=2)+'\n')
    print(json.dumps({'cases': len(records), 'max_error': max(r['max_abs_error'] for r in records),
                      'regression_example': result['regression_example']}))


if __name__ == '__main__':
    main()
