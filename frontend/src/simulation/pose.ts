import {Group, Matrix4, Object3D, Quaternion, Vector3} from 'three';
import {armJoints} from '../robots/robot-definition';
import type {BodyPose} from './runtime';

const axes = ['wheel_fl','wheel_fr','wheel_br','wheel_bl',...armJoints];
const x = new Vector3(1,0,0), z = new Vector3(0,0,1);
const infantryParts:Record<string,string[]>={
  gimbal_yaw:['yaw','pitch_motor_aux'],
  gimbal_fold:['fold','pitch_motor'],
  gimbal_pitch:['pitch','vision_camera','dji_video_transmitter'],
};
function matrix(p:number[]) {
  return new Matrix4().compose(new Vector3().fromArray(p),new Quaternion(p[4],p[5],p[6],p[3]),new Vector3(1,1,1));
}
function setPose(node:Object3D,pose:number[]) {
  node.position.fromArray(pose);
  node.quaternion.set(pose[4],pose[5],pose[6],pose[3]);
}

// The display model preserves the named PROTO nodes. Its Y-up conversion
// has already been undone by SceneView. Only the detached head needs a
// world-to-chassis transform. Each instance owns its own cloned nodes.
export function bindPose(group:Group) {
  const nodes = axes.map(name=>group.getObjectByName(name));
  const head = group.getObjectByName('detached_head');
  const inverse = new Quaternion();
  const parts=new Map(Object.values(infantryParts).flat().concat(axes.slice(0,4))
    .map(name=>[name,group.getObjectByName(name)]));
  const saved = [group,head,...nodes,...parts.values()].filter((n):n is Object3D=>!!n)
    .map(node=>({node,position:node.position.clone(),rotation:node.quaternion.clone(),scale:node.scale.clone()}));
  return {
    model:group.children[0],
    apply({base,q,head:free,links}:BodyPose) {
      setPose(group,base);
      if(links){
        // Infantry's exporter bakes the rest transform into the meshes.
        // Its groups are siblings even for successive gimbal hinges.
        const toBase=matrix(base).invert();
        for(const {name,pose,rest} of links){
          // The root already applies scale. Physics reports world metres,
          // while the GLB rest pose is expressed in the original model.
          const change=toBase.clone().multiply(matrix(pose));
          change.setPosition(new Vector3().setFromMatrixPosition(change).divideScalar(group.scale.x));
          change.multiply(matrix(rest).invert());
          for(const part of infantryParts[name]??[name]){
            const node=parts.get(part);
            if(node)change.decompose(node.position,node.quaternion,node.scale);
          }
        }
      } else if (q) {
        nodes.forEach((node,i)=>{
          if (!node) return;
          if (i<4) node.quaternion.setFromAxisAngle(x,q[i]);
          else if (i%4===0) node.quaternion.setFromAxisAngle(z,q[i]);
          else node.quaternion.setFromAxisAngle(x,i%4===2?q[i]:-q[i]);
        });
      }
      if (head && free) {
        setPose(head,free);
        inverse.copy(group.quaternion).invert();
        head.position.sub(group.position).applyQuaternion(inverse).divideScalar(group.scale.x);
        head.quaternion.premultiply(inverse);
      }
    },
    reset() {
      for(const {node,position,rotation,scale} of saved) {
        node.position.copy(position);
        node.quaternion.copy(rotation);
        node.scale.copy(scale);
      }
    },
  };
}
