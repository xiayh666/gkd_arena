#!/usr/bin/env python3
"""Run the M9025 browser rehearsal against a disposable clone of public business data."""
from pathlib import Path
import json,os,socket,subprocess,time,urllib.request,uuid
ROOT=Path(__file__).resolve().parents[2]
name='arena-defense-'+uuid.uuid4().hex[:8]
work=ROOT/'.local/course-report/defense';work.mkdir(parents=True,exist_ok=True)
runtime=None

def run(args,**kw):return subprocess.run(args,check=True,**kw)
def free_port():
 with socket.socket() as s:s.bind(('127.0.0.1',0));return s.getsockname()[1]
try:
 db_port,api_port=free_port(),free_port()
 run(['docker','run','-d','--name',name,'-p',f'127.0.0.1:{db_port}:5432','-e','POSTGRES_HOST_AUTH_METHOD=trust','postgres:16-alpine'],stdout=subprocess.DEVNULL)
 for _ in range(100):
  if subprocess.run(['docker','exec',name,'pg_isready','-h','127.0.0.1','-U','postgres'],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL).returncode==0:break
  time.sleep(.1)
 # Database stores public authoring data; no deployment credentials or private runtime directory is copied.
 dump=run(['docker','exec','arena-postgres','pg_dump','-p','15432','-U','arena','-d','arena','--no-owner','--no-privileges'],capture_output=True).stdout
 run(['docker','exec','-i',name,'psql','-U','postgres','-v','ON_ERROR_STOP=1'],input=dump,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
 config=json.loads((ROOT/'configs/infantry-local.json').read_text());config['manager_bind']=f'127.0.0.1:{api_port}'
 for kind in ['robots','worlds']:
  config['catalog'][kind]={key:str((ROOT/'configs'/value).resolve()) for key,value in config['catalog'][kind].items()}
 config['webots']['controller']=str((ROOT/'configs'/config['webots']['controller']).resolve())
 path=work/'platform.json';path.write_text(json.dumps(config))
 env=dict(os.environ,ARENA_DATABASE_URL=f'host=127.0.0.1 port={db_port} user=postgres dbname=postgres',ARENA_DEMO_API=f'http://127.0.0.1:{api_port}')
 with (work/'runtime.log').open('wb') as log:
  runtime=subprocess.Popen([str(ROOT/'target/debug/arena-runtime'),'--config',str(path),'--state-directory',str(work/'state')],env=env,cwd=ROOT,stdin=subprocess.DEVNULL,stdout=log,stderr=log)
  for _ in range(100):
   try:urllib.request.urlopen(env['ARENA_DEMO_API']+'/api/v1/health',timeout=1);break
   except Exception:
    if runtime.poll() is not None:raise RuntimeError('demo runtime startup failed; log kept locally')
    time.sleep(.1)
  else:raise RuntimeError('demo runtime not ready')
  run(['node','frontend/tests/browser/demo/defense-demo-check.mjs'],cwd=ROOT,env=env)
finally:
 if runtime:
  runtime.terminate()
  try:runtime.wait(timeout=8)
  except subprocess.TimeoutExpired:runtime.kill();runtime.wait()
 subprocess.run(['docker','rm','-fv',name],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
