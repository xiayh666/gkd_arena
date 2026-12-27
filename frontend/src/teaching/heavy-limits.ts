import defaults from './heavy-planner.json';

// Legacy alignment replaces entries. Keep the bundled reference immutable
// for other views, including the disconnected left-arm preview.
const axes = defaults.slice();

export function setRealAxes(left:typeof axes){
 for(const a of left){
  const i=axes.findIndex(existing=>existing.name===a.name);
  if(i>=0&&i<4)axes[i]=a;
 }
}

export function limits(side:number){
 return axes.slice(side*4,side*4+4).map(a=>[a.plan_min_rad,a.plan_max_rad]);
}

export function encoderTargets(q:number[]){
 return q.map((angle,i)=>axes[i].encoder_offset_rad+angle*axes[i].encoder_scale);
}

export function encoderVelocity(jointVelocity:number[]){
 return jointVelocity.map((v,i)=>v*axes[i].encoder_scale);
}

export function encoderJoints(p:number[]){
 return p.map((v,i)=>(v-axes[i].encoder_offset_rad)/axes[i].encoder_scale);
}

export function encoderBounds(i:number){
 const axis=axes[i];
 const plan=[axis.plan_min_rad,axis.plan_max_rad]
  .map(q=>axis.encoder_offset_rad+q*axis.encoder_scale).sort((a,b)=>a-b);
 return {soft:axis.soft_limits_rad,plan};
}
