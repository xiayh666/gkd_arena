#!/usr/bin/env python3
"""Install public exported Webots assets and local native configuration; never read private runtime state."""
import argparse
import json
from pathlib import Path
import shutil

REPO=Path(__file__).resolve().parents[2]
def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--assets',type=Path,required=True)
    parser.add_argument('--prototype-root',type=Path,required=True)
    parser.add_argument('--binary',type=Path,required=True)
    args=parser.parse_args()
    source=args.assets.resolve();prototype=args.prototype_root.resolve();binary=args.binary.resolve()
    assert binary.is_file(),'native binary missing'
    metadata=json.loads((source/'arena-import.json').read_text())
    assert metadata['robot_version']=='1.0.2' and metadata['appearance_triangles']==2075533
    destination=REPO/'assets/simulation/infantry/1.0.2'
    if not destination.exists():
        destination.mkdir(parents=True)
        for directory in ['meshes','assets','protos']:
            shutil.copytree(source/directory,destination/directory,symlinks=False)
        (destination/'worlds').mkdir()
        shutil.copy2(source/'worlds/ordinary.wbt',destination/'worlds/ordinary.wbt')
        for name in ['arena-import.json','physical-equivalence.json','visual-meshes.json','model.json']:
            shutil.copy2(source/name,destination/name)
    else:
        assert json.loads((destination/'arena-import.json').read_text())==metadata,'installed asset version differs'
    model=json.loads((destination/'model.json').read_text())
    hardware=json.loads((prototype/'services/control/simulation/infantry-hardware.json').read_text())
    profile=json.loads((prototype/'services/control/simulation/roboctrl-infantry.json').read_text())
    profile['serials'][0]['device']='/dev/serial1'
    profile['serials'].append({'name':'referee','device':'/dev/referee','baud_rate':115200,'raw':True})
    profile['referee']={'serial_name':'referee','offline_timeout':{'count':500,'unit':'milliseconds'},'ui_enabled':False}
    profile['udp_servers']=[{'key_':'control_udp','address':'127.0.0.1','port':11451}]
    profile['remote_loggers']=[{'key_':'telemetry','udp_name':'control_udp','address':'127.0.0.1','port':8080}]
    profile['robot']['motion_info']['remote_logger_key']='telemetry'
    native_path=REPO/'configs/native/infantry.json'
    native_path.parent.mkdir(exist_ok=True)
    if not native_path.exists():native_path.write_text(json.dumps(profile,indent=2)+'\n')
    motors=[]
    for entry in hardware['motors']:
        motor={'name':entry['name'],'model':entry['traits']['model'],'bus':entry['bus'],'id':entry['id'],**entry['binding'],'encoder_offset_rad':entry['encoder_offset_rad']}
        if motor['name']=='gimbal_yaw_motor':motor['encoder_offset_rad']=model['drive']['cad_to_forward_yaw_rad']
        if 'simulation' in entry:motor['calibration']=entry['simulation']
        motors.append(motor)
    definition={'config_version':1,'id':'infantry','version':'1.0.3',
        'model':{'prototype':'../../assets/robots/infantry/model/Infantry.proto','diagnostic_position_device':'chassis_gps',
            'wheel_contacts':[{'body_def':name.upper()+'_LINK','friction':model['drive']['coulomb_friction'][:2],'slip':model['drive']['force_dependent_slip']} for name in model['drive']['wheel_names']]},
        'can_buses':['can0','can1'],'serial_ports':['serial1','referee'],
        'programs':[{'id':'observer','purpose':'other','command':['/usr/bin/python3','/opt/robot/fixtures/telemetry.py'],'ready_file':'/work/observer.ready'},
            {'id':'roboctrl','purpose':'control','critical':True,'depends_on':['observer'],'interfaces':['can0','can1','serial1','referee'],
             'command':['/usr/bin/stdbuf','-oL','-eL','/opt/robot/native/roboctrl','--config','/opt/robot/native/config.json','--log','info']}],
        'read_only_mounts':[{'source':'../../tools/stage3/assets','target':'/opt/robot/fixtures'},
            {'source':str(binary),'target':'/opt/robot/native/roboctrl'},
            {'source':'../native/infantry.json','target':'/opt/robot/native/config.json'}],
        'hardware':{'devices':{'schema_version':1,'joints':hardware['joints'],'motors':motors,'command_timeout_ms':50,'sample_timeout_ms':50},
            'imus':[{'name':'pitch','orientation_device':'gimbal_imu','gyro_device':'gimbal_gyro','serial_port':'serial1'}],
            'remotes':[{'name':'operator','serial_port':'serial1'}]}}
    path=REPO/'configs/robots/infantry.json'
    if not path.exists():path.write_text(json.dumps(definition,indent=2)+'\n')
    print(json.dumps({'installed':str(destination),'definition':str(path),'triangles':metadata['appearance_triangles'],'competition':False}))
if __name__=='__main__':main()
