"""Project measured encoder values into the isolated Heavy simulation."""
import json
import math
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
POSE = ROOT / 'doc/heavy-step-update/left-probe-pose.json'


def project(robot, profile, snapshot):
    """Use private scene copies. No movement, CAN access or persistent calibration writes."""
    motors = {m['id']: m for m in robot['hardware']['devices']['motors'] if m['bus'] == 'can0'}
    axes = {a['index'] + 1: a for a in profile['arms']}
    values = snapshot['encoder_rad']
    if set(values) != {'1', '2', '3', '4'}:
        raise ValueError('expected one encoder reading per left-arm axis')
    plan = []
    for i in range(1, 5):
        motor, axis = motors[i], axes[i]
        p = values[str(i)]
        scale = axis['encoder_scale']
        offset = axis['encoder_offset_rad']
        pmax = axis['position_range_rad']
        if not (motor['joint'] == axis['name'] and scale == motor['direction'] * motor['ratio']
                and offset == motor['encoder_offset_rad'] and motor['protocol_config']['master_id'] == axis['feedback_id']
                and motor['protocol_config']['position_range_rad'] == pmax and scale != 0
                and math.isfinite(p) and abs(p) <= pmax):
            raise ValueError(f'inconsistent calibration or reading on axis {i}')
        qlo, qhi = axis['min_rad'], axis['max_rad']
        lo, hi = axis.get('effective_range_rad',axis['measured_range_rad'])
        if not 0.04 < hi-lo < math.tau:
            raise ValueError('expected single-turn calibration')
        turns = round((p-(lo+hi)/2)/math.tau)
        if turns:
            shift = turns * math.tau
            if (i not in (3,4) or not -pmax <= lo+shift < hi+shift <= pmax
                    or not lo+shift-.003 <= p <= hi+shift+.003):
                raise ValueError(f'ambiguous encoder turn on axis {i}')
            offset += shift
            lo += shift
            hi += shift
        # Match the bench's 0.02 rad guard and 0.002 rad inward recovery bias.
        recovered = p
        if p < lo+.02:
            recovered = min(hi-.02, lo+.022)
        elif p > hi-.02:
            recovered = max(lo+.02, hi-.022)
        raw_joint = (p-offset)/scale
        q = min(axis['plan_max_rad'],max(axis['plan_min_rad'],(recovered-offset)/scale))
        # The official teaching interface transmits integer stick units.
        stick = round(q * 660 / math.pi)
        command = min(qhi, max(qlo, stick*math.pi/660))
        plan.append(dict(id=i, joint=axis['name'], measured_rad=p, turns=turns,
                         encoder_offset_rad=offset, encoder_scale=scale,
                         recovery_rad=recovered-p, recovered_rad=recovered,
                         raw_joint_rad=raw_joint, joint_rad=q, stick=stick, command_rad=command,
                         expected_encoder_rad=command*scale+offset))
    return plan


def apply_turns(robot, profile, plan):
    for item in plan:
        if not item['turns']:
            continue
        name = item['joint']
        motor = next(m for m in robot['hardware']['devices']['motors'] if m['joint'] == name)
        axis = next(a for a in profile['arms'] if a['name'] == name)
        if 'effective_range_rad' in axis:
            axis['effective_range_rad'] = [v+item['turns']*math.tau for v in axis['effective_range_rad']]
        axis['measured_range_rad'] = [v+item['turns']*math.tau for v in axis['measured_range_rad']]
        motor['encoder_offset_rad'] = axis['encoder_offset_rad'] = item['encoder_offset_rad']


if __name__ == '__main__':
    definition = json.loads((ROOT/'configs/robots/assembly27.json').read_text())
    native = json.loads((ROOT/'configs/heavy/real2sim.json').read_text())
    from heavy_real2sim import RECORD
    print(json.dumps(project(definition, native, json.loads(RECORD.read_text())['fold_reference']), indent=2))
