import {workspaceResponse} from './downloads/workspace';
export interface Program {
  id: string;
  phase: string;
  restart_count: number;
  last_exit_code?: number | null;
  scheduling?: {degraded_reason?: string | null} | null;
  error: string | null;
}
export interface Robot {
  instance_id: string;
  definition_id: string;
  phase: string;
  environment_running: boolean;
  devices_ready: boolean;
  programs: Program[];
  failure: string | null;
  isolation?: { generation?:string; can_buses: string[]; serial_ports: string[] } | null;
}
export interface Status {
  capabilities?: string[];
  scene: {
    id: string;
    phase: string;
    physics_running: boolean;
    competition_enabled: boolean;
    robots: Robot[];
  };
}
export interface Operation {
  id: string;
  state: string;
  message?: string;
}
export async function request<T>(path: string, method = "GET", signal?: AbortSignal): Promise<T> {
  const response = await workspaceResponse("/api/v1/" + path, {
    method,
    cache: "no-store",
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10000)]) : AbortSignal.timeout(10000),
  });
  const body = await response.json();
  if (!response.ok)
    throw Error(body.message || `请求失败 (${response.status})`);
  return body;
}
export const phase: Record<string, string> = {
  unknown: "未知",
  configured: "已配置",
  starting: "启动中",
  software_running: "软件运行中",
  running: "运行中",
  stopped: "已停止",
  failed: "失败",
  safe: "安全状态",
  backoff: "等待重试",
  exited: "已退出",
};

export interface DeviceModel {
  product_key?:string;
  read_only?:boolean;
  name: string;
  protocol: string;
  command_mode: string;
  command_limit: number;
  reduction: number;
  torque_nm_at_limit: number | null;
  parameter_source: string;
  parameters: Record<string, unknown>;
}
export interface Hinge {
  name:string; passive:boolean; axis:number[]; anchor:number[];
  min_stop:number|null; max_stop:number|null;
}
export interface VisualModel {
  cad_format?:'step'|'stl';
  size_m?:number[];
  hinges?:Hinge[];
  joint_meshes?:Record<string,string[]>;
  part_names?:Record<string,string>;
  components?:Record<string,{name:string;kind:'assembly'|'camera'|'video';properties?:Record<string,string>}>;
  color_encoding?:'srgb'|'linear';
  part_meshes?:Record<string,string[]>;
  source_kind?: "webots_proto";
  model_revision?: string;
  url: string;
  poster: string;
  triangles: number;
  source_sha256?: string;
  up_axis: string;
  nodes: string[];
}
export interface Definition {
  operator_profile?: "chassis_gimbal" | "dual_arm";
  electromagnets?:{name:string;bus:string;command_id:number;bit:number}[];
  camera_mounts?:string[];
  interfaces?:InterfaceConfiguration;
  visual?: VisualModel | null;
  instance_id: string;
  definition_id: string;
  version: string | null;
  joints?: string[];
  can_buses: string[];
  serial_ports: string[];
  programs: { id: string; depends_on: string[]; critical: boolean; interfaces?:string[] }[];
  motors: {
    name: string;
    model: string;
    bus: string;
    id: number;
    joint: string;
    feedback?: {master_id?:number;position_range_rad?:number;velocity_range_rad_s?:number};
  }[];
  imus: { name: string; serial_port: string }[];
  remotes: { name: string; serial_port: string }[];
}
export interface Catalog {
  scene_id: string;
  robots: Definition[];
  device_models: DeviceModel[];
}

export interface SceneInstance {
  model_revision?:string|null;
  id: string;
  template: string;
  translation_m: [number, number, number];
  yaw_rad: number;
  programs: string[] | null;
}
export interface SceneWorld {key:string;fingerprint:string;mesh_url:string|null}
export type ObjectGeometry = {kind:"box";size_m:[number,number,number]} | {kind:"sphere";radius_m:number} | {kind:"cylinder";radius_m:number;height_m:number};
export interface SceneObject {id:string;geometry:ObjectGeometry;translation_m:[number,number,number];yaw_rad:number;color:string;mass_kg:number|null}
export interface SceneDraft {
  ground_rolling_resistance?:number|null;
  ground_friction?:number|null;
  objects?:SceneObject[];
  world?: SceneWorld|null;
  id: string;
  robots: SceneInstance[];
}
export interface SceneDocument {
  key: string;
  revision: string;
  document: SceneDraft;
}
export interface Workspace {
  id: string;
  loaded_scene: string;
  loaded_revision: string;
  scenes: { key: string; id: string; robot_count: number; revision: string }[];
  templates: {
    key: string;
    model_revision?:string|null;
    variant_id?:string;
    is_current?:boolean;
    variant_name?:string;
    visual?:VisualModel|null;
    definition_id: string;
    version: string | null;
    programs: string[];
  }[];
}
export async function write<T>(
  path: string,
  body: unknown,
  method = "POST",
): Promise<T> {
  const response = await workspaceResponse("/api/v1/" + path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  const data = await response.json();
  if (!response.ok)
    throw Error(data.message || `请求失败 (${response.status})`);
  return data;
}

export interface ProgramSpec {
  files?:{source:string;target:string}[]|null;
  native_launch?: {executable:string;configuration:string|null;arguments:string[]};
  id: string;
  purpose: 'control' | 'vision' | 'navigation' | 'other';
  execution: {kind:'native'} | {kind:'docker_image';image:string};
  command: string[] | null;
  interfaces: string[];
  depends_on: string[];
  critical: boolean;
  restart: {mode:'never'} | {mode:'on_failure';max_retries:number;backoff_ms:number};
  ready_file: string | null;
  startup_timeout_ms: number;
}
export interface ProgramDocument {revision:string;programs:ProgramSpec[]}


export interface RobotVariantSpec {programs?:ProgramSpec[];device_models?:DeviceModel[];interfaces?:InterfaceConfiguration;component_names?:Record<string,string>;removed_components?:string[];entries?:Record<string,ComponentEntry>;parts?:Record<string,string[]>;mesh_colors?:Record<string,string>;name:string;colors:Record<string,string>;motors:Record<string,string>}
export interface RobotVariant {id:string;revision:string;spec:RobotVariantSpec;prototype:string;visual:VisualModel|null}

export interface MotorConfiguration {name:string;model:string;bus:string;id:number;joint:string;ratio:number;direction:number;encoder_offset_rad:number;protocol_config?:unknown}
export interface ComponentEntry {lidar?:{housing?:boolean;bracket?:boolean;enabled:boolean;mount:{parent:string;translation_m:[number,number,number];rotation:[number,number,number,number]};horizontal_resolution:number;vertical_resolution:number;max_range_m:number};camera?:{enabled?:boolean;mount?:{parent:string;translation_m:[number,number,number];rotation:[number,number,number,number]};width:number;height:number;fps:number;fov_deg:number};video?:{codec:"h264"|"h265";bitrate_mbps:number};description?:string;name:string;kind:"component"|"appearance";component_type?:"custom"|"camera"|"video"|"motor"|"lidar";model?:string;motor?:MotorConfiguration|null}

export interface CanInterface {name:string;bitrate:number}
export interface SerialInterface {name:string;baud_rate:number;data_bits:number;stop_bits:number;parity:'none'|'even'|'odd'}
export interface NetworkEndpoint {name:string;protocol:'tcp'|'udp';address:'127.0.0.1'|'::1';port:number}
export interface InterfaceConnection {interface:string;address?:number}
export interface InterfaceConfiguration {can:CanInterface[];serial:SerialInterface[];network:NetworkEndpoint[];components:Record<string,InterfaceConnection>;programs:Record<string,string[]>}
