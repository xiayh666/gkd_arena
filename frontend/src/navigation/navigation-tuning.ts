export const mppiDefaults = {
  samples:512, steps:28, dt:.1, temperature:.3, noise:.6, noise_correlation_s:.7,
  noise_forward_scale:.35, noise_lateral_scale:.25, blocked_confirmation_s:1.5,
  max_speed:.8, acceleration:1, pointcloud_ignore_radius:0, pointcloud_density_radius:.15, pointcloud_min_neighbors:0, radius:.38, margin:.08, tolerance:.18, lookahead:1.5, corridor:2, corridor_enabled:true, debug_overlap_stop:false,
  goal_weight:12, running_goal_weight:2, path_weight:3, terminal_velocity_weight:2,
  smoothness_weight:.08, effort_weight:.05, obstacle_weight:.08,
  velocity_pid_enabled:true, velocity_pid_kp:.5, velocity_pid_ki:0, velocity_pid_kd:0,
};
export type MppiConfig = typeof mppiDefaults;
export type MppiKey = keyof MppiConfig;
export type MppiDraft = Record<MppiKey,string>;
type NumericKey=Exclude<MppiKey,'corridor_enabled'|'debug_overlap_stop'|'velocity_pid_enabled'>;
export interface Parameter {key:NumericKey;label:string;min:number;max:number;step:number;unit?:string;help:string}
const field=(key:NumericKey,label:string,min:number,max:number,step:number,help:string,unit?:string):Parameter=>({key,label,min,max,step,help,unit});
const radiusLimit = 2;

// Unit-scale profiles predate scene scaling and include hand-tuned footprints.
// For other sizes, use the same 0.38 m calibration as the simulated MID360.
export function footprint(scale = 1) {
  const actual = mppiDefaults.radius * scale;
  const minimum = scale === 1 ? .1 : Math.max(.1, Number(actual.toPrecision(14)));
  const unsupported = actual > radiusLimit
    ? '缩放后的车体足迹半径超过 2 m，无法开始导航。请缩小机器人。'
    : undefined;
  return {minimum, maximum:radiusLimit, unsupported};
}

// Adapt only initial recommendations, never a live edit or a submitted value.
export function tuningForScale(scale:number, saved?:MppiConfig) {
  const config = saved ?? mppiDefaults;
  if (scale === 1) return config;
  const {minimum, maximum} = footprint(scale);
  const radius = Math.min(maximum, Math.max(minimum, saved?.radius ?? 0));
  const corridor = config.corridor_enabled && config.corridor <= radius * 2
    ? (Math.floor(radius * 20 + 1e-10) + 1) / 10 : config.corridor;
  return {...config, radius, corridor};
}

export const mppiGroups = [
 {title:'运动与足迹',fields:[
  field('max_speed','速度上限',.05,3,.05,'导航速度设定上限','m/s'),
  field('acceleration','加速度上限',.1,3,.1,'速度设定变化与预测制动使用的加速度','m/s²'),
  field('pointcloud_density_radius','密度邻域半径',.01,2,.01,'三维半径邻域离群点滤波，作用于完整地图点云证据','m'),
  field('pointcloud_min_neighbors','最少邻居数',0,100,1,'邻域中不含自身的最少点数；0关闭密度滤波'),
  field('radius','足迹半径',.1,radiusLimit,.01,'以底盘中心为圆心的碰撞检查半径；同一半径用于忽略底盘内回波','m'),
  field('margin','安全余量',0,Infinity,.01,'障碍物膨胀软代价的宽度，预测轨迹逐步累计；0关闭软膨胀，不改变碰撞足迹','m'),
  field('corridor','走廊宽度',.5,10,.1,'MPPI 超出路线两侧范围后逐渐增加偏离代价，允许绕障和返回','m'),
  field('lookahead','前瞻上限',.2,4,.1,'临时点搜索范围，还受预测时域约束','m'),
  field('tolerance','终点容差',.05,.5,.01,'进入原始终点容差并停稳后完成导航','m'),
  field('blocked_confirmation_s','受阻确认',.1,10,.1,'确认观测障碍限制前等待的持续时间','s'),
 ]},
 {title:'速度方向 PID',fields:[
  field('velocity_pid_kp','比例 Kp',0,10,.05,'根据实际速度偏离路径方向的横向分量修正速度'),
  field('velocity_pid_ki','积分 Ki',0,10,.01,'累计横向速度误差；输出与积分均有界'),
  field('velocity_pid_kd','微分 Kd',0,10,.01,'根据横向速度误差变化率修正；定位噪声可能被放大'),
 ]},
 {title:'预测与采样',fields:[
  field('samples','采样数量',64,2048,64,'每轮随机预测的轨迹数量；增加会提高计算量'),
  field('steps','预测步数',8,64,1,'预测时长等于步数乘以时间步长'),
  field('dt','时间步长',.025,.2,.005,'预测模型每一步的时间间隔','s'),
  field('temperature','温度',.001,10,.01,'越小越偏向低代价样本，需结合有效样本量观察'),
  field('noise','噪声上限',.001,3,.01,'速度扰动的标准差上限','m/s'),
  field('noise_correlation_s','时间相关',.025,5,.025,'控制扰动随时间变化的平滑尺度','s'),
  field('noise_forward_scale','纵向扰动',.01,2,.01,'纵向标准差相对速度上限的比例'),
  field('noise_lateral_scale','横向扰动',.01,2,.01,'横向标准差相对速度上限的比例'),
 ]},
 {title:'代价权重',fields:[
  field('goal_weight','末端接近目标',0,1000,.1,'越大越重视预测结束时靠近当前跟踪目标；进入目标容差范围后不再惩罚距离'),
  field('path_weight','沿路径行驶',0,1000,.1,'越大越倾向沿当前局部参考路径行驶；偏离不超过10厘米时不惩罚，A*绕行时跟随绕行路径'),
  field('smoothness_weight','减少速度突变',0,1000,.01,'越大越不愿突然改变速度指令的大小或方向'),
  field('obstacle_weight','避障权重',0,1000,.01,'控制膨胀区累计代价；轨迹越贴近障碍、停留越久代价越高，碰撞仍直接淘汰'),
 ]},
];
export function tuningDraft(config:MppiConfig):MppiDraft {
 return Object.fromEntries(Object.entries({...mppiDefaults,...config}).map(([key,value])=>[key,String(value)])) as MppiDraft;
}
export function parseTuning(draft:MppiDraft, scale=1):{config:MppiConfig;errors:Partial<Record<MppiKey,string>>} {
 const config={...mppiDefaults},errors:Partial<Record<MppiKey,string>>={};
 // Preserve legacy profile fields for compatibility; the controller no longer uses them.
 for(const key of ['running_goal_weight','terminal_velocity_weight','effort_weight'] as const){
  const value=Number(draft[key]);if(Number.isFinite(value)&&value>=0&&value<=1000)config[key]=value;
 }
 const enabled=draft.corridor_enabled??'true';
 if(enabled!=='true'&&enabled!=='false')errors.corridor_enabled='请选择是否限制路线走廊';
 config.corridor_enabled=enabled!=='false';
 const debug=draft.debug_overlap_stop??'false';
 if(debug!=='true'&&debug!=='false')errors.debug_overlap_stop='请选择重叠处理模式';
 config.debug_overlap_stop=debug==='true';
 const pid=draft.velocity_pid_enabled??'true';
 if(pid!=='true'&&pid!=='false')errors.velocity_pid_enabled='请选择速度方向 PID 状态';
 config.velocity_pid_enabled=pid==='true';
 for(const parameter of mppiGroups.flatMap(group=>group.fields)){
  const raw=draft[parameter.key],value=Number(raw);
  if(!raw.trim()||!Number.isFinite(value)||value<parameter.min||value>parameter.max||(['samples','steps','pointcloud_min_neighbors'].includes(parameter.key)&&!Number.isInteger(value)))errors[parameter.key]=`${parameter.min}${Number.isFinite(parameter.max)?`–${parameter.max}`:" 及以上"}${['samples','steps','pointcloud_min_neighbors'].includes(parameter.key)?'，整数':''}`;
  else config[parameter.key]=value;
 }
 const {minimum,maximum,unsupported}=footprint(scale);
 if(unsupported)errors.radius=unsupported;
 else if(errors.radius || config.radius<minimum)errors.radius=`足迹半径应为 ${minimum}–${maximum} m`;
 if(config.corridor_enabled&&config.corridor<=2*config.radius)errors.corridor='需大于车体直径';
 return {config,errors};
}
export const activeNavigationStates=new Set(['planning','following_route','approaching','recovering','waiting_for_observation']);
