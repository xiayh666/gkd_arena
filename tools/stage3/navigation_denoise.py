#!/usr/bin/env python3
"""Isolated complete sentry/Webots online denoise verification. No motor program."""
import argparse
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request

REPO=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(REPO/'tools/stage3'))
from lifecycle import wait


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--browser',action='store_true')
    parser.add_argument('--headless',action='store_true')
    parser.add_argument('--keep-running',action='store_true')
    parser.add_argument('--port',type=int,default=17902)
    args=parser.parse_args()
    with socket.socket() as listener:listener.bind(('127.0.0.1',args.port))
    root=Path(tempfile.mkdtemp(prefix='arena-navigation-denoise-'))
    print('Evidence:',root,flush=True)
    def public(path):
        with urllib.request.urlopen('http://127.0.0.1:17900/api/v1/'+path,timeout=5) as response:return json.load(response)
    variant=next(v for v in public('definitions/infantry%3A1.0.3/variants') if v['id']=='sentry')
    robot=json.loads((REPO/'configs/robots/infantry.json').read_text())
    for mount in robot.get('read_only_mounts',[]):mount['source']=str((REPO/'configs/robots'/mount['source']).resolve())
    robot['model']['prototype']=str(REPO/'assets/robots/infantry/model'/variant['prototype'])
    workspace=Path('/home/arena/gkd/GKD.RoboNav')
    robot['programs']=[{'id':'navigation','purpose':'navigation','execution':{'kind':'native'},'files':[{'source':str(workspace),'target':'/opt/robot/GKD.RoboNav'}],
     'command':['/usr/bin/python3','/opt/robot/GKD.RoboNav/tools/arena_source.py','--lidar','mid360','--binary','/opt/robot/GKD.RoboNav/target/release/robonav','--config','/opt/robot/GKD.RoboNav/configs/sentry.json','--denoise-capture','/work/denoise-input.json'],
     'interfaces':['navigation_data'],'depends_on':[],'ready_file':'/work/navigation-ready','startup_timeout_ms':60000}]
    robot['interfaces']=variant['spec']['interfaces'];robot['interfaces']['programs']={'navigation':['navigation_data']}
    lidar=variant['spec']['entries']['component:mid360']['lidar']
    robot['hardware']['lidars']=[{'name':'mid360','device':'arena_lidar_mid360','horizontal_resolution':lidar['horizontal_resolution'],'vertical_resolution':lidar['vertical_resolution'],'max_range_m':lidar['max_range_m'],'interface':'navigation_data','address':'127.0.0.1','port':19090}]
    (root/'robot.json').write_text(json.dumps(robot))
    (root/'scene.json').write_text(json.dumps({'config_version':1,'id':'navigation-denoise','world':str(REPO/'assets/simulation/infantry/1.0.2/worlds/ordinary.wbt'),'robots':[{'id':'sentry','definition':'robot.json','translation_m':[-2,-2,.02],'yaw_rad':0}]}))
    (root/'platform.json').write_text(json.dumps({'config_version':1,'manager_bind':f'127.0.0.1:{args.port}','scene':'scene.json','webots':{'executable':'/usr/bin/webots','controller':str(REPO/'target/debug/arena-webots'),'headless':args.headless,'startup_timeout_ms':120000}}))
    log=(root/'runtime.log').open('w')
    process=subprocess.Popen([str(REPO/'target/debug/arena-runtime'),'--config',str(root/'platform.json'),'--state-directory',str(root/'state')],stdout=log,stderr=subprocess.STDOUT,start_new_session=True)
    origin=f'http://127.0.0.1:{args.port}'
    def api(path,body=None):
        request=urllib.request.Request(origin+'/api/v1/'+path,data=json.dumps(body).encode() if body is not None else None,headers={'Content-Type':'application/json'})
        with urllib.request.urlopen(request,timeout=5) as response:return json.load(response)
    def online():
        try:return api('health')
        except OSError:return None
    def operation(path):
        op=api(path,{});result=wait(lambda:(value if (value:=api('operations/'+op['id']))['state'] in ['completed','failed'] else None),180)
        assert result['state']=='completed',result
    browser=None;browser_log=None
    report={'passed':False,'native_motor_control_started':False,'formal_project_modified':False,'source':'complete sentry, original ordinary world, live Webots LiDAR/IMU'}
    try:
        wait(online,10)
        if args.browser:
            browser_log=(root/'browser.log').open('w')
            browser=subprocess.Popen(['node','tests/browser/navigation/navigation-denoise-check.mjs'],cwd=REPO/'frontend',env=dict(os.environ,ARENA_DENOISE_ORIGIN=origin,ARENA_DENOISE_OUTPUT=str(root/'browser'),ARENA_DENOISE_READY=str(root/'browser-ready')),stdout=browser_log,stderr=subprocess.STDOUT)
            wait(lambda:(root/'browser-ready').exists(),120)
        operation('scene/start')
        print('Scene started, waiting for model...',flush=True)
        seen=[]
        def latest():
            view=api('robots/sentry/navigation');snapshot=view.get('snapshot') or {};denoise=snapshot.get('denoise') or {};pair=denoise.get('result')
            if snapshot.get('state')=='tracking':
                state=(snapshot.get('sequence'),denoise.get('state'),denoise.get('reason'))
                if not seen or state!=seen[-1]:seen.append(state)
            return view if denoise.get('state')=='ready' and pair and pair['raw_hit_cells']>0 else None
        view=wait(latest,60);first=view['snapshot']['denoise']['result'];print('First model:',{key:first[key] for key in ['sequence','raw_hit_cells','removed_cells','evidence_points','timings_ms']},flush=True)
        views=[view];deadline=time.monotonic()+12
        while time.monotonic()<deadline:
            current=latest()
            if current and current['snapshot']['denoise']['result']['sequence']>views[-1]['snapshot']['denoise']['result']['sequence']:views.append(current)
            if len(views)>=6:break
            time.sleep(.1)
        assert len(views)>=3,seen[-10:]
        (root/'snapshots.json').write_text(json.dumps(views))
        generation=api('status')['scene']['robots'][0]['isolation']['generation']
        captured=root/'state/navigation-denoise'/generation/'sentry/work/denoise-input.json'
        if captured.exists():(root/'inference-input.json').write_bytes(captured.read_bytes())
        pair=views[-1]['snapshot']['denoise']['result'];removed=sum(a==100 and b==-1 for a,b in zip(pair['raw_grid']['data'],pair['grid']['data']))
        assert removed==pair['removed_cells']
        assert all(a==b or a==100 and b==-1 for a,b in zip(pair['raw_grid']['data'],pair['grid']['data']))
        report.update(passed=True,origin=origin,url=origin+'/projects/navigation-denoise',runtime_pid=process.pid,frames=len(views),sequence_range=[views[0]['snapshot']['denoise']['result']['sequence'],pair['sequence']],last={key:pair[key] for key in ['raw_hit_cells','kept_hit_cells','removed_cells','unconfirmed_cells','evidence_points','model_sha256','timings_ms']})
        if browser:
            assert browser.wait(timeout=90)==0,(root/'browser.log').read_text()
            report['browser']=json.loads((root/'browser/report.json').read_text())
        if not args.keep_running:
            operation('scene/stop');assert not api('robots/sentry/navigation')['available'];report['stop_withdrawal']=True
        else:
            (root/'public-view.json').write_text(json.dumps(views[-1]))
            print('Kept for visual acceptance:',report['url'],flush=True)
    except Exception:
        report['passed']=False
        report['last_states']=seen[-12:] if 'seen' in locals() else []
        raise
    finally:
        if browser and browser.poll() is None:browser.terminate();browser.wait(timeout=5)
        if browser_log:browser_log.close()
        if not args.keep_running or not report.get('passed'):
            try:operation('scene/stop')
            except Exception as error:report['stop_error']=str(error)
            process.terminate();process.wait(timeout=15)
        log.close();(root/'report.json').write_text(json.dumps(report,indent=2));print(json.dumps(report,indent=2),flush=True)
        destination=REPO/'doc/navigation-denoise';destination.mkdir(exist_ok=True)
        (destination/'live-verification.json').write_text(json.dumps(report|{'evidence_directory':str(root)},indent=2)+'\n')


if __name__=='__main__':main()
