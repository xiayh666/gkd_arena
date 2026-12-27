"""The Heavy bench accepts a strict subset of the Arena terminal's 13 channels."""
import json
import math
import re

PROTOCOL = "heavy-left-v1"
STEP = math.pi / 660
NAMES = ("arm_left_base", "arm_left_shoulder", "arm_left_elbow", "arm_left_wrist")
CHANNELS = (0, 1, 4, 8)
NEUTRAL = [0, 0, 0, 0, 0, 2, 2, 0, 0, 0, 0, 0, 0]
MAX_ID = (1 << 53) - 1
KEY = re.compile("[0-9a-f]{64}")
FIELDS = {
    "state": {"action"}, "claim": {"action"},
    "send": {"action", "lease", "sequence", "values"},
    "release": {"action", "lease"},
}


def _unique(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("duplicate field")
        result[key] = value
    return result


def parse(line):
    """Reject unknown fields or ambiguous JSON before it reaches the lease."""
    if not 1 <= len(line) <= 2048:
        raise ValueError("invalid request length")
    data = json.loads(line.decode("utf-8"), object_pairs_hook=_unique)
    if not isinstance(data, dict) or data.get("type") != "bench":
        raise ValueError("invalid envelope")
    request = data.get("request")
    action = request.get("action") if isinstance(request, dict) else None
    if not isinstance(action, str) or action not in FIELDS or request.keys() != FIELDS[action]:
        raise ValueError("invalid action")
    fields = {"type", "request", "id"}
    if action in ("claim", "send"):
        fields.add("ticket")
        _check_key(data.get("ticket"))
    if fields != data.keys() or not counter(data["id"]):
        raise ValueError("invalid envelope")
    if action in ("send", "release"):
        _check_key(request["lease"])
    if action == "send" and not counter(request["sequence"]):
        raise ValueError("invalid sequence")
    return data


def _check_key(value):
    if not isinstance(value, str) or not KEY.fullmatch(value):
        raise ValueError("invalid handle")


def counter(value):
    return type(value) is int and 0 < value <= MAX_ID


def vector(values, size=4):
    return (isinstance(values, (tuple, list)) and len(values) == size and
            all(type(x) in (int, float) and math.isfinite(x) for x in values))


def joint_limits(axes):
    """Use only the calibrated left arm. Never round a boundary outwards."""
    if len(axes) != 4:
        raise ValueError("需要左臂四轴标定")
    limits = []
    for i, axis in enumerate(axes):
        if (axis["index"] != i or axis["name"] != NAMES[i] or
                axis["feedback_id"] != 17 + 2*i):
            raise ValueError("左臂轴顺序或应答 ID 不匹配")
        lo, hi = axis["plan_min_rad"], axis["plan_max_rad"]
        if not vector([lo, hi], 2) or not -math.pi <= lo < hi <= math.pi:
            raise ValueError("左臂规划范围无效")
        a, b = round(lo / STEP), round(hi / STEP)
        if a >= b or abs(a*STEP-lo) > 1e-9 or abs(b*STEP-hi) > 1e-9:
            raise ValueError("左臂规划范围与遥控通道刻度不匹配")
        limits.append((a*STEP, b*STEP))
    return tuple(limits)


def target(values, limits):
    """Only neutral or one explicit left-arm pose. No gestures, buttons or gain."""
    if (not isinstance(values, list) or len(values) != 13 or
            any(type(v) is not int or abs(v) > 660 for v in values)):
        raise ValueError("invalid operator frame")
    if values == NEUTRAL:
        return None
    expected = NEUTRAL.copy()
    expected[12] = 12
    q = []
    for channel, (lo, hi) in zip(CHANNELS, limits, strict=True):
        expected[channel] = values[channel]
        angle = values[channel] * STEP
        if not lo <= angle <= hi:
            raise ValueError("outside joint limits")
        q.append(angle)
    if values != expected:
        raise ValueError("not an isolated left-arm pose")
    return q
