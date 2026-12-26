import type {Definition,ProgramSpec} from '../api';
export const validProgramId = (id: string) => /^[a-zA-Z0-9_-]{1,64}$/.test(id);
// Incomplete form input remains local until the complete document can be persisted.
export function programValidation(programs:ProgramSpec[],definition:Definition):string|null{
 const ids=new Set(programs.map(p=>p.id));
 if(ids.size!==programs.length)return '程序标识不能重复';
 for(const p of programs){
  if(!validProgramId(p.id))return '请填写有效的程序标识';
  if(p.native_launch&&(!p.native_launch.executable.startsWith('/')||(p.native_launch.configuration!==null&&!p.native_launch.configuration.startsWith('/'))||p.execution.kind!=='native'||[p.native_launch.executable,p.native_launch.configuration||'',...p.native_launch.arguments].some(v=>v.includes('\0'))))return '请填写有效的本机程序与配置文件路径';
  if(!p.native_launch&&p.command!==null&&(!p.command[0]?.startsWith('/')||p.command.some(a=>a.includes('\0'))))return '请填写可执行文件的绝对路径';
  if(p.execution.kind==='docker_image'&&!/^[a-zA-Z0-9][a-zA-Z0-9._/:@-]{0,255}$/.test(p.execution.image))return '请填写有效的本机镜像名称';
  if(!Number.isInteger(p.startup_timeout_ms)||p.startup_timeout_ms<1||p.startup_timeout_ms>60000)return '启动超时需为 1–60000 毫秒';
  if(p.ready_file!==null&&(!/^\/(work|run)\/.+/.test(p.ready_file)||p.ready_file.endsWith('/')||p.ready_file.includes('\0')||p.ready_file.split('/').includes('..')))return '就绪文件需位于 /work 或 /run 下';
  if(p.depends_on.some(id=>!ids.has(id)))return '请先移除对已删除程序的依赖';
  if(p.interfaces.some(id=>![...definition.can_buses,...definition.serial_ports,...(definition.interfaces?.network.map(n=>n.name)||[])].includes(id)))return '请选择已声明的接口';
  if(p.restart.mode==='on_failure'&&(!Number.isInteger(p.restart.max_retries)||p.restart.max_retries<1||p.restart.max_retries>1000||!Number.isInteger(p.restart.backoff_ms)||p.restart.backoff_ms<1||p.restart.backoff_ms>60000))return '请填写有效的重试次数和间隔';
 }
 const resolved=new Set<string>();
 while(resolved.size<programs.length){const before=resolved.size;for(const p of programs)if(p.depends_on.every(id=>resolved.has(id)))resolved.add(p.id);if(before===resolved.size)return '程序依赖不能形成循环';}
 return null;
}
