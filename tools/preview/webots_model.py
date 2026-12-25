"""Strict static visual projection of the installed, non-template Webots PROTO.
The PROTO stays authoritative. Collision/physics fields are parsed but not rendered.
Unsupported visual node types fail instead of falling back to a different model.
"""
import json
import re
from dataclasses import dataclass, field
import numpy as np

@dataclass
class Node:
    kind: str
    name: str = ''
    fields: dict = field(default_factory=dict)

class Parser:
    def __init__(self, text):
        if '%{' in text or '%<' in text:
            raise ValueError('template PROTO requires evaluation by Webots')
        text = re.sub(r'#[^\n]*', '', text)
        self.tokens = re.findall(r'"(?:\\.|[^"\\])*"|[{}\[\]]|[^\s{},\[\]]+', text)
        self.index = 0
        self.defs = {}

    def pop(self):
        value = self.tokens[self.index]
        self.index += 1
        return value

    def node(self):
        name = ''
        kind = self.pop()
        if kind == 'DEF':
            name = self.pop()
            kind = self.pop()
        if kind == 'USE':
            return self.defs[self.pop()]
        assert self.pop() == '{', kind
        node = Node(kind, name)
        if name:
            self.defs[name] = node
        while self.tokens[self.index] != '}':
            key = self.pop()
            assert key not in node.fields, key
            node.fields[key] = self.value()
        self.pop()
        return node

    def value(self):
        token = self.tokens[self.index]
        if token == '[':
            self.pop()
            result = []
            while self.tokens[self.index] != ']':
                value = self.value()
                result.extend(value if isinstance(value, list) else [value])
            self.pop()
            return result
        if token == 'IS':
            self.pop()
            return {'IS': self.pop()}
        if token in ('DEF', 'USE') or (self.index + 1 < len(self.tokens) and self.tokens[self.index + 1] == '{'):
            return self.node()
        if token.startswith('"'):
            return json.loads(self.pop())
        try:
            result = []
            while True:
                try:
                    number = float(self.tokens[self.index])
                except ValueError:
                    break
                result.append(number)
                self.pop()
            if result:
                return result
        except IndexError:
            pass
        return self.pop()

    def robot(self):
        # Skip the PROTO interface, not a potentially matching node in a comment.
        start = self.tokens.index('[')
        depth = 1
        while depth:
            start += 1
            depth += (self.tokens[start] == '[') - (self.tokens[start] == ']')
        self.index = start + 2
        node = self.node()
        assert node.kind == 'Robot'
        return node

def vector(node, key, default):
    value = node.fields.get(key, default)
    return default if isinstance(value, dict) and 'IS' in value else value

def transform(node):
    result = np.eye(4)
    result[:3, 3] = vector(node, 'translation', [0., 0., 0.])
    axis_angle = vector(node, 'rotation', [0., 0., 1., 0.])
    axis = np.array(axis_angle[:3], dtype=float)
    angle = axis_angle[3]
    if angle:
        axis /= np.linalg.norm(axis)
        x, y, z = axis
        skew = np.array([[0, -z, y], [z, 0, -x], [-y, x, 0]])
        result[:3, :3] = np.eye(3) + np.sin(angle)*skew + (1-np.cos(angle))*(skew@skew)
    result[:3, :3] = result[:3, :3] @ np.diag(vector(node, 'scale', [1., 1., 1.]))
    return result

def visuals(node, matrix=None):
    for shape, world, _ in linked_visuals(node, matrix):
        yield shape, world


def linked_visuals(node, matrix=None, joint=None):
    """Associate shapes with the nearest joint only, in the original world frame."""
    matrix = np.eye(4) if matrix is None else matrix
    if node.kind in ('Robot', 'Solid', 'Pose', 'Transform', 'Group'):
        local = transform(node)
        for child in node.fields.get('children', []):
            yield from linked_visuals(child, matrix@local, joint)
    elif node.kind == 'HingeJoint':
        params = node.fields['jointParameters']
        if vector(params, 'position', [0.])[0] != 0:
            raise ValueError('nonzero initial joint position requires explicit projection')
        devices = node.fields.get('device', [])
        motors = [d.fields.get('name') for d in devices if d.kind == 'RotationalMotor']
        owner = motors[0] if len(motors) == 1 else None
        if not motors:
            owner = node.name
        yield from linked_visuals(node.fields['endPoint'], matrix,
                                  owner if isinstance(owner, str) else None)
    elif node.kind == 'Shape':
        yield node, matrix, joint
    elif node.kind not in ('GPS', 'InertialUnit', 'Gyro', 'Accelerometer', 'Camera', 'Lidar', 'TouchSensor', 'Emitter', 'Receiver', 'LED'):
        raise ValueError('unsupported visual node '+node.kind)
