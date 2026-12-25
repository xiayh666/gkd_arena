#!/usr/bin/env python3
"""Export only public authoring APIs; never scan runtime state or credentials."""
import argparse
import json
import os
from pathlib import Path
from urllib.parse import quote
from urllib.request import urlopen

parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument('--url',default='http://127.0.0.1:17900')
parser.add_argument('--output',type=Path,required=True)
args=parser.parse_args()
def get(path):
    with urlopen(args.url.rstrip('/')+'/api/v1/'+path,timeout=60) as response:
        return json.load(response)
project=get('project')
catalog=get('catalog')
result={'schema_version':1,'project_id':project['id'],'programs':{},'variants':{},'scenes':{}}
for definition in catalog['robots']:
    key=definition['definition_id']+':'+(definition.get('version') or 'unversioned')
    prefix='definitions/'+quote(key,safe='')
    result['programs'][key]=get(prefix+'/programs')
    variants=get(prefix+'/variants')
    result['variants'][key]=variants if isinstance(variants,list) else variants['variants']
for scene in project['scenes']:
    result['scenes'][scene['key']]=get('project/scenes/'+quote(scene['key'],safe=''))
with open(args.output,'x',opener=lambda p,flags:os.open(p,flags,0o600)) as file:
    json.dump(result,file,ensure_ascii=False,indent=2)
    file.flush()
    os.fsync(file.fileno())
print(json.dumps({'project':project['id'],'robot_versions':len(result['programs']),'current_protos':sum(len(v) for v in result['variants'].values()),'scenes':len(result['scenes'])},ensure_ascii=False))
