#!/usr/bin/env python3
"""Select SAC/MPPI for the stopped navigation-denoise scene through public APIs."""
import argparse
import json
from pathlib import Path
import time
import urllib.error
import urllib.request


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('controller', choices=['sac', 'mppi'])
    parser.add_argument('--url', default='http://127.0.0.1:17900')
    parser.add_argument('--start', action='store_true')
    parser.add_argument('--sac-model', type=Path, help='Host actor.npz under GKD.RoboNav/models')
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[2]
    evidence = root/'doc/navigation-sac'
    selected_model = None
    if args.sac_model:
        if args.controller != 'sac':
            raise ValueError('--sac-model requires SAC')
        models = Path('/home/arena/gkd/GKD.RoboNav/models').resolve()
        host_model = args.sac_model.resolve()
        relative = host_model.relative_to(models)
        import sys
        sys.path.insert(0, str(models.parent/'tools'))
        from route_sac import Policy
        Policy(host_model)  # Verify graph, checksum and action units before any write.
        selected_model = str(Path('/opt/robot/GKD.RoboNav/models')/relative)

    def api(path, data=None, method=None):
        request = urllib.request.Request(args.url+'/api/v1/'+path,
            data=None if data is None else json.dumps(data).encode(),
            headers={'Content-Type': 'application/json'}, method=method)
        try:
            return json.load(urllib.request.urlopen(request, timeout=180))
        except urllib.error.HTTPError as e:
            raise RuntimeError(e.read().decode()) from e

    status = api('status')['scene']
    if status['phase'] != 'stopped':
        raise RuntimeError('Stop the scene before switching local controllers')
    if api('project')['loaded_scene'] != 'navigation-denoise':
        raise RuntimeError('Load navigation-denoise before switching')
    endpoint = 'definitions/infantry:1.0.3/variants/sentry/programs'
    document = api(endpoint)
    program = next(p for p in document['programs'] if p['id'] == 'navigation')
    if not program['command'] or not any(c.endswith('/arena_source.py') for c in program['command']):
        raise RuntimeError('Unexpected navigation entry; refusing to replace it')
    evidence.mkdir(parents=True, exist_ok=True)
    backup = evidence/'program-before-sac.json'
    if not backup.exists():
        backup.write_text(json.dumps(document, indent=2)+'\n')
    command = program['command'][:]
    for flag in ['--local-controller', '--sac-model']:
        if flag in command:
            index = command.index(flag)
            del command[index:index+2]
    if args.controller == 'sac':
        command += ['--local-controller', 'sac']
        if selected_model:
            command += ['--sac-model', selected_model]
    if command != program['command']:
        program['command'] = command
        api(endpoint, document, 'PUT')
    project = api('project')
    template = next(t for t in project['templates'] if t['variant_id'] == 'sentry' and t['is_current'])
    scene = api('project/scenes/navigation-denoise')
    robot = next(r for r in scene['document']['robots'] if r['id'] == 'sentry-1')
    robot.update(template=template['key'], model_revision=template['model_revision'])
    saved = api('project/scenes/navigation-denoise',
                {'revision': scene['revision'], 'document': scene['document']}, 'PUT')
    api('project/scenes/navigation-denoise/load', {'revision': saved['revision']})
    report = {'controller': args.controller, 'scene_revision': saved['revision'],
              'template': template['key'], 'command': command, 'started': False}
    if args.start:
        operation = api('scene/start', {})
        print('Starting isolated Webots scene...', flush=True)
        deadline = time.monotonic()+180
        while time.monotonic() < deadline:
            result = api('operations/'+operation['id'])
            if result['state'] in ('completed', 'failed'):
                if result['state'] != 'completed':
                    raise RuntimeError(json.dumps(result))
                report['started'] = True
                break
            time.sleep(.5)
        else:
            raise TimeoutError('scene startup timeout')
    (evidence/'deployment.json').write_text(json.dumps(report, indent=2)+'\n')
    print(json.dumps(report, indent=2))


if __name__ == '__main__':
    main()
