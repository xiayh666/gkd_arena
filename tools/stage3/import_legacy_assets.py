#!/usr/bin/env python3
"""One-time geometry migration tool. Prototype is an external, read-only authoring source.

Exports native Webots model/field files to a NEW directory. The new runtime never imports
prototype services, controllers, identities, terminal wiring, or private runtime state.
"""
import argparse
import json
import re
import hashlib
from pathlib import Path
import sys
from types import SimpleNamespace


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--prototype-root', required=True, type=Path)
    parser.add_argument('--source', required=True, type=Path)
    parser.add_argument('--output', required=True, type=Path)
    args = parser.parse_args()
    prototype = args.prototype_root.resolve()
    output = args.output.resolve()
    if output.exists():
        raise ValueError('output must be a new directory; existing assets are never overwritten')
    sys.path.insert(0, str(prototype / 'services/control'))
    import engine_control.simulation_drive as authoring
    from webots_geometry import collision_node
    # Use corrected Webots serialization; never edit the prototype's authoring source.
    authoring.collision_node = collision_node
    from engine_control.simulation_drive import prepare_drive
    from engine_control.simulation_field import prepare_field
    combat_geometry = json.loads((prototype / 'services/control/simulation/infantry-combat.json').read_text())
    _, model = prepare_drive(args.source.resolve(), 'mm', output, combat=combat_geometry)
    # A headless appearance variant changes only visual Mesh nodes, never physical bodies,
    # collision geometry, sensors, joints, masses, inertia, material/contact parameters.
    # Full-resolution appearance remains in the original exported PROTO/assets.
    import numpy as np
    import engine_control.simulation_drive as authoring
    original_visuals = authoring.link_shapes
    try:
        authoring.link_shapes = lambda *_: ''
        config = json.loads((prototype / 'services/control/simulation/infantry-drive.json').read_text())
        config['combat'] = combat_geometry
        origins = {key: np.asarray(part['origin_world_m']) for key, part in model['parts'].items()}
        physics, _ = authoring.drive_proto(model['joint_profile'], origins, config,
            model.get('armor_modules'), model.get('shooter'), model.get('collision_geometry'))
        physics = physics.replace('PROTO GkdInfantryDrive [', 'PROTO GkdInfantryPhysics [')
        full = (output / 'protos/GkdInfantryDrive.proto').read_text()
        def physical_blocks(text):
            kinds = r'(?:Physics|HingeJointParameters|RotationalMotor|PositionSensor|InertialUnit|Gyro|Accelerometer|GPS|boundingObject\s+\w+)'
            blocks = []
            for match in re.finditer(r'\b' + kinds + r'\s*\{', text):
                start = text.index('{', match.start())
                depth, end = 1, start + 1
                while depth:
                    depth += (text[end] == '{') - (text[end] == '}')
                    end += 1
                blocks.append(' '.join(text[match.start():end].split()))
            return blocks
        assert physical_blocks(full) == physical_blocks(physics), 'headless variant changed physical nodes'
        physics_digest = hashlib.sha256(json.dumps(physical_blocks(full)).encode()).hexdigest()
        (output / 'physical-equivalence.json').write_text(json.dumps({'identical': True,
            'physical_blocks': len(physical_blocks(full)), 'sha256': physics_digest}, indent=2))
        (output / 'protos/GkdInfantryPhysics.proto').write_text(physics)
    finally:
        authoring.link_shapes = original_visuals
    field = prepare_field(SimpleNamespace(values={'simulation_field': {
        'model': str(prototype / 'assets/fields/RMUL2027_3V3.STL'),
        'units': 'mm', 'up_axis': '-Y', 'floor_coordinate_m': .42}}), output)
    drive = model['drive']
    # Ordinary simulation: preserve native model and contact coefficients, no competition nodes.
    text = '#VRML_SIM R2025a utf8\nWorldInfo { basicTimeStep 2 coordinateSystem "ENU"\n'
    text += ' contactProperties [ ContactProperties { material1 "omni_wheel" material2 "ground" '
    text += 'coulombFriction [ ' + ' '.join(map(str, drive['coulomb_friction'])) + ' ] '
    text += 'forceDependentSlip [ ' + ' '.join(map(str, drive['force_dependent_slip'])) + ' ] '
    text += 'bounce 0 softCFM 0.0001 bumpSound "" rollSound "" slideSound "" } ]\n}\n'
    text += field.viewpoint() + '\nBackground { skyColor [ .16 .18 .21 ] }\n'
    text += 'DirectionalLight { direction -.4 .3 -1 intensity 1 }\n'
    text += field.ground_node(output / 'worlds') + '\n'
    (output / 'worlds/ordinary.wbt').write_text(text)
    (output / 'arena-import.json').write_text(json.dumps({'schema_version': 1, 'robot_version': '1.0.2',
        'source_sha256': model['sha256'], 'appearance_triangles': model['triangles'],
        'corrections': ['Measured convex collision hulls replace enclosing articulation boxes/cylinders', 'Webots R2025a fallback cylinder collision axis is local Z, not Y'],
        'reference': 'https://github.com/cyberbotics/webots/blob/R2025a/docs/reference/cylinder.md'}, indent=2))
    print(json.dumps({'output': str(output), 'model_sha256': model['sha256'],
        'triangles': model['triangles'], 'field': field.report, 'competition_runtime_imported': False, 'headless_variant_keeps_identical_physics': True}, indent=2))


if __name__ == '__main__':
    main()
