import {teachingTitle} from './labels';
import {DownloadGate} from '../downloads/DownloadGate';
import {motionModel} from '../simulation/display';
import * as Effect from 'effect/Effect';
import {useServices} from '../ui/Application';
import {sceneModel} from '../downloads/loadModel';
import {DownloadService} from '../downloads/library';
import {useCallback} from 'react';
import type {Group} from 'three';
import ArmView, {type ArmViewProps} from './ArmView';

const preview = '/assets/robots/heavy-teaching-1.0.7.glb';
function source(managed: boolean){
 const light = sceneModel(preview);
 return managed ? light : Effect.catch(light, () => sceneModel('/assets/robots/heavy-1.0.7.glb'));
}
export default function ArmPoseScene(props:ArmViewProps) {
 const app = useServices();
 const load = useCallback((accept:(model:Group)=>void, reject:()=>void) =>
   app.consume(props.realtime ? motionModel(preview) : source(app.read(DownloadService).enabled), accept, reject),
   [app, props.realtime]);
 return <DownloadGate urls={[preview]} subject={teachingTitle}>
   <ArmView {...props} load={load}/>
   {props.children}
 </DownloadGate>;
}
