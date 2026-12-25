"""Create an editable robot draft from a local static PROTO and its meshes."""
import argparse
import json
import os
from pathlib import Path
import re
from export_webots_model import export, OUTPUT


def import_proto(proto, destination, name, version, output=OUTPUT):
    if not re.fullmatch(r'[A-Za-z0-9_-]{1,48}', name) or not re.fullmatch(r'[A-Za-z0-9_.-]{1,16}', version):
        raise ValueError('invalid robot name or version')
    proto = proto.resolve(strict=True)
    if proto.suffix != '.proto' or destination.suffix != '.json':
        raise ValueError('expected .proto input and .json definition')
    for path in (destination, proto.with_suffix('.editor.json')):
        if path.exists():
            raise FileExistsError(path)
    draft = dict(config_version=1, id=name, version=version, programs=[],
                 model=dict(prototype=os.path.relpath(proto, destination.parent.resolve())),
                 hardware=dict(devices=dict(schema_version=1, motors=[],
                                            command_timeout_ms=50, sample_timeout_ms=50)))
    export(proto, output)
    destination.parent.mkdir(parents=True, exist_ok=True)
    with destination.open('x') as stream:
        json.dump(draft, stream, indent=2)
        stream.write('\n')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('proto', type=Path)
    parser.add_argument('definition', type=Path)
    parser.add_argument('--name', required=True)
    parser.add_argument('--version', default='1.0.0')
    parser.add_argument('--output', type=Path, default=OUTPUT)
    args = parser.parse_args()
    import_proto(args.proto, args.definition, args.name, args.version, args.output)
