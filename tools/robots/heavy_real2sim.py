"""Synchronize Heavy encoder mappings. Offline only, no access to any bus."""
import argparse
import json
import math
import struct
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
ROBOT = ROOT / "configs/robots/assembly27.json"
NATIVE = ROOT / "configs/heavy/real2sim.json"
RECORD = ROOT / "doc/heavy-step-update/real2sim.json"


def fit(pairs):
    # Unwrapped simultaneous readings, both in radians. No assumed wrap period.
    if len(pairs) < 3 or not all(math.isfinite(v) for row in pairs for v in row):
        raise ValueError("need at least three finite joint/encoder pairs")
    x, y = zip(*pairs)
    if len(set(x)) < 3:
        raise ValueError("need three distinct mechanical angles")
    xm, ym = sum(x)/len(x), sum(y)/len(y)
    slope = sum((a-xm)*(b-ym) for a,b in pairs)/sum((a-xm)**2 for a in x)
    if not math.isfinite(slope) or slope == 0:
        raise ValueError("invalid encoder slope")
    offset = ym-slope*xm
    error = max(abs(a*slope+offset-b) for a,b in pairs)
    return slope, offset, error


def positive_key_direction(i, sample):
    axis = ("+Z", "-X", "+X", "-X")[(i-1) % 4]
    view = sample["view"]
    if (sample["key"] != "D" or view not in ("+"+axis[1], "-"+axis[1])
            or sample["rotation"] not in ("cw", "ccw")):
        raise ValueError("invalid direction observation")
    return (1 if sample["rotation"] == "ccw" else -1) * (1 if view == axis else -1)


def direction(sample):
    # Observer looks toward the pivot from the positive parent-frame axis.
    axis = ("+Z", "-X", "+X", "-X")[(sample["id"]-1) % 4]
    if sample["view"] != "+" + axis[1] or sample["rotation"] not in ("cw", "ccw"):
        raise ValueError("unexpected observation frame")
    dp = sample["end_rad"] - sample["start_rad"]
    goal = sample["target_end"] - sample["target_start"]
    if not (0.002 <= abs(dp) <= 0.3 and dp*goal > 0 and
            abs(dp-goal) <= .15 and sample["min_cmd"] <= 0 <= sample["max_cmd"] and
            (sample["max_cmd"] if dp > 0 else -sample["min_cmd"]) > 0):
        raise ValueError("insufficient or inconsistent motion; check for wrap, drift or reversed response")
    physical = (1 if sample["rotation"] == "ccw" else -1) * (1 if axis[0] == "+" else -1)
    return physical if dp > 0 else -physical


def infer_pmax(row):
    """Reverse the exact 16-bit position decode used by the bench; require uniqueness."""
    points = [row[k] for k in ('start_rad', 'via_rad', 'end_rad')]
    largest = max(map(abs, points))
    candidates = set()
    # 2*count - 65535 is odd. RID 21 is stored as IEEE binary32.
    for n in range(1, 65536, 2):
        p = struct.unpack('<f', struct.pack('<f', largest * 65535 / n))[0]
        if p < largest:
            break
        if all((2*round((x/p+1)*32767.5)/65535-1)*p == x for x in points):
            candidates.add(p)
    if len(candidates) != 1:
        raise ValueError(f"axis {row['id']} needs an explicit RID 21 reading")
    return candidates.pop()


def sync(robot, native, record):
    motors = {m['id']: m for m in robot['hardware']['devices']['motors'] if m['bus']=='can0'}
    axes = {a['index']+1:a for a in native['arms']}
    ids = record['measured_left_feedback'] + record['provisional_right_feedback']
    if len(set(ids)) != 8 or len(ids) != 8:
        raise ValueError("expected eight unique feedback IDs")
    for i, master in enumerate(ids, 1):
        m, a = motors[i], axes[i]
        if i <= 4:
            # Native controller ceiling in joint rad/s. Teaching additionally
            # schedules each axis in encoder units, including the base belt.
            a['max_velocity_rad_s'] = 2.0
        if a['name'] != m['joint']:
            raise ValueError("controller and device axis mismatch")
        cfg = m['protocol_config'] = {'master_id':master, 'dm_queries':True}
        if i <= 4 and "left_mit" in native:
            cfg["mit"] = True
        probe = record.get("left_probe", {}).get(str(i))
        if probe:
            pm, vm, tm = probe["limits"]
            cfg.update(timeout_ticks=probe["timeout_ticks"], velocity_range_rad_s=vm, position_range_rad=pm)
            a.update(velocity_range_rad_s=vm, position_range_rad=pm)
            if native["arm_torque_limits"][i-1] != tm:
                raise ValueError("torque mapping differs from bench")
        observations = record.get('directions', {}).get(str(i), [])
        if any(s['id'] != i for s in observations):
            raise ValueError("wrong observation axis")
        signs = {direction(s) for s in observations}
        manual = record.get('positive_key_observations', {}).get(str(i))
        if manual:
            signs.add(positive_key_direction(i, manual))
        if len(signs) > 1:
            raise ValueError(f"conflicting observations on axis {i}")
        arc = record.get('local_encoder_ranges', {}).get(str(i))
        pmax = cfg.get('position_range_rad', 12.5)
        if arc:
            if arc['id'] != i or not signs:
                raise ValueError("ambiguous axis or missing direction")
            arc = encoder_arc(arc)
            pmax = arc['position_range_rad']
            if not math.isfinite(pmax) or not 0 < pmax or max(map(abs, arc['unwrapped_rad'])) > pmax:
                raise ValueError("arc exceeds encoder range")
            if probe and pmax != probe['limits'][0]:
                raise ValueError("PMAX disagrees with probe")
            cfg['position_range_rad'] = pmax
            a['position_range_rad'] = pmax
        cal = record['calibration'].get(str(i))
        if cal:
            if not cal['source'].strip() or cal['joint'] != m['joint']:
                raise ValueError("missing calibration source or wrong axis")
            pairs = cal['pairs_rad']
            if not all(a['min_rad'] <= q <= a['max_rad'] and abs(p) <= pmax for q,p in pairs):
                raise ValueError("measurement outside model or encoder range")
            slope, offset, error = fit(pairs)
            if not 0 <= error <= cal['max_error_rad']:
                raise ValueError(f"axis {i} residual {error} rad")
            if max(abs(slope*a[k]+offset) for k in ('min_rad','max_rad')) > pmax:
                raise ValueError("model would saturate encoder")
            m.update(ratio=abs(slope), direction=1 if slope>0 else -1, encoder_offset_rad=offset)
        elif arc:
            # Only the belt-driven base uses an inferred travel ratio.
            start, _, end = arc['unwrapped_rad']
            sign = next(iter(signs))
            ratio = abs(end-start) / (a['max_rad']-a['min_rad']) if i == 1 else 1.0
            origin = min(start, end) if sign > 0 else max(start,end)
            m.update(ratio=ratio, direction=sign,
                     encoder_offset_rad=origin-sign*ratio*a['min_rad'])
            ref = record.get('fold_reference', {})
            angle = ref.get('estimated_joint_rad', {}).get(str(i))
            if angle is not None:
                m['encoder_offset_rad'] = ref['encoder_rad'][str(i)] - sign*ratio*angle
        else:
            m.update(ratio=1.0, direction=next(iter(signs), 1), encoder_offset_rad=0.0)
        rest = record.get('gravity_rest',{}).get(str(i)) if arc and not cal else None
        if rest:
            m['encoder_offset_rad'] = rest['encoder']-rest['angle']*m['direction']
        if signs and m['direction'] not in signs:
            raise ValueError("measured rotation contradicts paired angle fit")
        a.update(feedback_id=master, encoder_scale=m['ratio']*m['direction'],
                 encoder_offset_rad=m['encoder_offset_rad'])


        # Preserve mechanical stops for physics. Only constrain planned motion.
        lo, hi = a['min_rad'], a['max_rad']
        a.pop('measured_range_rad', None)
        a.pop('effective_range_rad', None)
        if arc:
            first, _, last = arc['unwrapped_rad']
            low, high = sorted((first,last))
            a["measured_range_rad"] = [low, high]
            if rest:
                if i==2:
                    low=min(low,rest['encoder'])
                if i==3:
                    high=max(high,rest['encoder'])
                left,right=sorted(a['encoder_offset_rad']+v*a['encoder_scale'] for v in (lo,hi))
                low,high=max(low,left),min(high,right)
                a['effective_range_rad']=[low,high]
            q = lambda p: (p-a['encoder_offset_rad']) / a['encoder_scale']
            low_q, high_q = sorted((q(low+.02), q(high-.02)))
            unit = math.pi/660
            lo = math.ceil(max(lo,low_q)/unit)*unit
            hi = math.floor(min(hi,high_q)/unit)*unit
            if high-low <= .04 or lo >= hi:
                raise ValueError("no usable teaching range")
        a.update(plan_min_rad=lo, plan_max_rad=hi)


def encoder_arc(row):
    """Select the directed single-turn arc containing the observed interior point."""
    a, b, c = (row[key] for key in ('start_rad','via_rad','end_rad'))
    if row['id'] not in (1,2,3,4) or not all(math.isfinite(x) for x in (a,b,c)):
        raise ValueError("invalid encoder sample")
    via, end = (b-a) % math.tau, (c-a) % math.tau
    if min(via, end, abs(via-end), math.tau-via, math.tau-end) <= 37.5/65535:
        raise ValueError("indistinguishable points on the encoder circle")
    if via > end:
        end -= math.tau
        via -= math.tau
    return dict(row, sweep_rad=end, unwrapped_rad=[a,a+via,a+end])


def planner_output(native):
    planner = [{k:a[k] for k in ('name','plan_min_rad','plan_max_rad','encoder_scale','encoder_offset_rad')}
               for a in sorted(native['arms'],key=lambda a:a['index'])]
    for axis in native['arms']:
        if 'measured_range_rad' in axis:
            lo,hi = axis.get('effective_range_rad',axis['measured_range_rad'])
            planner[axis['index']]['soft_limits_rad'] = [lo+.02,hi-.02]
    frontend = ROOT / 'frontend/src/teaching/heavy-planner.json'
    return frontend, planner


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply',action='store_true')
    parser.add_argument('--observe', nargs=2, metavar=('ID', 'cw|ccw'), action='append', default=[])
    parser.add_argument('--log', type=Path, default=ROOT.parents[1]/'target/heavy-direction.jsonl')
    parser.add_argument('--ranges', type=Path, nargs='?', const=ROOT.parents[1]/'target/heavy-ranges.jsonl')
    args = parser.parse_args()
    robot, native, record = [json.loads(p.read_text()) for p in (ROBOT,NATIVE,RECORD)]
    if args.ranges:
        latest = {}
        for line in args.ranges.read_text().splitlines():
            row = json.loads(line)
            i = row['id']
            if "pending_rad" in row:
                print(f"Skipping unfinished axis {i}")
                continue
            if "min_rad" in row and "max_rad" in row:
                print(f"Skipping old two-point record for axis {i}; no interior point")
                continue
            arc = encoder_arc(row)
            arc['position_range_rad'] = infer_pmax(arc)
            latest[str(i)] = arc
        if not latest:
            parser.error("no complete three-point arc")
        record.setdefault('local_encoder_ranges', {}).update(latest)
        print("Local encoder intervals (rad)", latest)
    for raw_id, rotation in args.observe:
        i = int(raw_id)
        if i not in (1,2,3,4):
            parser.error("expected left arm ID 1..4")
        rows = [json.loads(line) for line in args.log.read_text().splitlines()]
        sample = next((row for row in reversed(rows) if row['id'] == i), None)
        if sample is None:
            parser.error(f"no measurement for {i}")
        sample.update(view='+Z' if i == 1 else '+X', rotation=rotation)
        history = record.setdefault('directions', {}).setdefault(str(i), [])
        if any(item['time_ns'] == sample['time_ns'] for item in history):
            parser.error("sample already used")
        history.append(sample)
        print("axis",i,"direction",direction(sample),"sample",sample)
    sync(robot, native, record)
    if (args.observe or args.ranges) and not args.apply:
        return
    frontend, planner = planner_output(native)
    for path, data in [(ROBOT,robot),(NATIVE,native),(frontend,planner)] + ([(RECORD,record)] if args.observe or args.ranges else []):
        if args.apply:
            path.write_text(json.dumps(data, ensure_ascii=False, indent=2)+'\n')
        elif json.loads(path.read_text()) != data:
            raise SystemExit(f"mapping drift: {path}")
    print("Heavy mapping verified; endpoint axes", sorted(record.get("local_encoder_ranges",{})), "angle fits", sorted(record["calibration"]))


if __name__ == '__main__':
    main()
