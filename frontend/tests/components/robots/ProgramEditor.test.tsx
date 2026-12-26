import {beforeEach,afterEach,expect,test,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '../../fixtures/render';
import {useState} from 'react';
import {Notifications} from '@/ui/notifications';
import {useProgramEditor} from '@/robots/useProgramEditor';
import type {Definition,ProgramDocument} from '@/api';
const definition:Definition={definition_id:'fixture',instance_id:'a',version:'1.0.0',can_buses:['can0'],serial_ports:['imu'],motors:[],imus:[],remotes:[],programs:[]};
const initial:ProgramDocument={revision:'first',programs:[{id:'control',purpose:'control',execution:{kind:'native'},command:null,interfaces:[],depends_on:[],critical:true,restart:{mode:'never'},ready_file:null,startup_timeout_ms:3000}]};
function Harness(){const [selected,setSelected]=useState<string|null>(null);const editor=useProgramEditor(definition,true,selected,setSelected);return <><section aria-label="程序列表">{editor.list}</section><section aria-label="程序属性">{editor.properties}</section></>}
beforeEach(()=>{const data=new Map<string,string>();Object.defineProperty(window,'localStorage',{configurable:true,value:{getItem:(key:string)=>data.get(key)??null,setItem:(key:string,value:string)=>data.set(key,value),removeItem:(key:string)=>data.delete(key),clear:()=>data.clear()}});});
afterEach(()=>{cleanup();vi.restoreAllMocks();});
// 新增镜像程序保存明确的入口参数；源入口保持null，避免前端覆盖未知私有值。
test('adds and saves image program while preserving source entry',async()=>{
 const fetcher=vi.spyOn(globalThis,'fetch').mockImplementation(async(_url,options)=>new Response(JSON.stringify(options?.method==='PUT'?{revision:'second',programs:JSON.parse(String(options.body)).programs}:initial),{status:200}));
 render(<Notifications><Harness/></Notifications>);
 await screen.findByRole('treeitem',{name:'程序 control'});
 fireEvent.click(screen.getByRole('treeitem',{name:'程序 control'}));
 expect(screen.getByLabelText('启动入口')).toHaveValue('源配置');
 fireEvent.contextMenu(screen.getByRole('tree',{name:'模块目录'}));
 expect(screen.getAllByRole('menuitem')).toHaveLength(1);
 fireEvent.click(screen.getByRole('menuitem',{name:'添加程序'}));
 fireEvent.change(await screen.findByLabelText('程序标识'),{target:{value:'navigation'}});
 fireEvent.keyDown(screen.getByLabelText('程序标识'),{key:'Enter'});
 expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
 fireEvent.mouseDown(screen.getByLabelText('运行环境'));
 fireEvent.click(await screen.findByRole('option',{name:'Docker 镜像'}));
 fireEvent.change(screen.getByLabelText('本机镜像'),{target:{value:'alpine:3.21'}});
 fireEvent.change(screen.getByLabelText('可执行文件'),{target:{value:'/bin/sh'}});
 fireEvent.change(screen.getByLabelText('启动参数'),{target:{value:'-c\nsleep 60'}});
 await waitFor(()=>expect(fetcher.mock.calls.some(([,options])=>options?.method==='PUT')).toBe(true));
 const body=JSON.parse(String(fetcher.mock.calls.find(([,options])=>options?.method==='PUT')![1]!.body));
 expect(body.programs[0].command).toBeNull();
 expect(body.programs[1]).toMatchObject({id:'navigation',execution:{kind:'docker_image',image:'alpine:3.21'},command:['/bin/sh','-c','sleep 60']});
 fireEvent.contextMenu(screen.getByRole('treeitem',{name:'程序 navigation'}));
 expect(screen.queryByRole('menuitem',{name:'保存'})).not.toBeInTheDocument();
});
// 自动保存遇到版本冲突保留本地内容，暂停写入，不能回写覆盖远端。
test('preserves local edits and pauses automatic writes on conflict',async()=>{
 const fetcher=vi.spyOn(globalThis,'fetch').mockImplementation(async(_url,options)=>new Response(JSON.stringify(options?.method==='PUT'?{message:'revision conflict'}:initial),{status:options?.method==='PUT'?409:200}));
 render(<Notifications><Harness/></Notifications>);
 fireEvent.click(await screen.findByRole('treeitem',{name:'程序 control'}));
 fireEvent.click(screen.getByLabelText('关键程序'));
 await screen.findByText('自动保存失败：revision conflict。本地内容已保留。');
 expect(screen.getByLabelText('关键程序')).not.toBeChecked();
 expect(JSON.parse(window.localStorage.getItem('arena.program.draft.v1.definitions/fixture%3A1.0.0/programs')!).programs[0].critical).toBe(false);
 await new Promise(resolve=>setTimeout(resolve,650));
 expect(fetcher.mock.calls.filter(([,options])=>options?.method==='PUT')).toHaveLength(1);
});

test('an online event and reopening do not resubmit an ambiguous program save', async () => {
 const fetcher = vi.spyOn(globalThis,'fetch').mockImplementation(async (_url, options) => {
  if (options?.method === 'PUT') throw Error('offline');
  return Response.json(initial);
 });
 const view = render(<Notifications><Harness/></Notifications>);
 fireEvent.click(await screen.findByRole('treeitem',{name:'程序 control'}));
 fireEvent.click(screen.getByLabelText('关键程序'));
 await screen.findByText('自动保存失败：offline。本地内容已保留。');
 fireEvent(window, new Event('online'));
 view.unmount();
 render(<Notifications><Harness/></Notifications>);
 fireEvent.click(await screen.findByRole('treeitem',{name:'程序 control'}));
 expect(screen.getByLabelText('关键程序')).not.toBeChecked();
 fireEvent(window, new Event('online'));
 fireEvent.contextMenu(screen.getByRole('treeitem',{name:'程序 control'}));
 await screen.findByRole('menuitem',{name:'重试同步'});
 expect(fetcher.mock.calls.filter(([, options]) => options?.method === 'PUT')).toHaveLength(1);
});

// 行内命名拒绝重名；Esc取消不改草稿，失焦确认和双击改名不需要弹窗。
test('validates inline names and supports cancel blur rename and context delete',async()=>{
 vi.spyOn(globalThis,'fetch').mockResolvedValue(new Response(JSON.stringify(initial),{status:200}));
 render(<Notifications><Harness/></Notifications>);
 fireEvent.click(await screen.findByRole('button',{name:'添加程序'}));
 let input=await screen.findByLabelText('程序标识');
 fireEvent.change(input,{target:{value:'control'}});fireEvent.keyDown(input,{key:'Enter'});
 expect(input).toHaveAttribute('aria-invalid','true');
 fireEvent.keyDown(input,{key:'Escape'});
 expect(screen.queryByLabelText('程序标识')).not.toBeInTheDocument();
 expect(screen.queryByText('请填写可执行文件的绝对路径')).not.toBeInTheDocument();
 fireEvent.click(screen.getByRole('button',{name:'添加程序'}));
 input=await screen.findByLabelText('程序标识');fireEvent.change(input,{target:{value:'vision'}});fireEvent.blur(input);
 const vision=screen.getByRole('treeitem',{name:'程序 vision'});
 fireEvent.doubleClick(vision);input=screen.getByLabelText('程序标识');fireEvent.change(input,{target:{value:'perception'}});fireEvent.keyDown(input,{key:'Enter'});
 expect(screen.queryByRole('treeitem',{name:'程序 vision'})).not.toBeInTheDocument();
 fireEvent.contextMenu(screen.getByRole('treeitem',{name:'程序 perception'}));
 expect(screen.queryByRole('menuitem',{name:'添加程序'})).toBeNull();
 expect(screen.getByRole('menuitem',{name:'重命名'})).toBeInTheDocument();
 fireEvent.click(screen.getByRole('menuitem',{name:'删除程序'}));
 expect(screen.queryByRole('treeitem',{name:'程序 perception'})).not.toBeInTheDocument();
 expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

// 较早的保存响应不能覆盖持续输入；后续写入使用新的revision且串行执行。
test('serializes automatic writes without replacing newer input',async()=>{
 let finishFirst:((response:Response)=>void)|undefined;
 const writes:{revision:string;programs:ProgramDocument['programs']}[]=[];
 vi.spyOn(globalThis,'fetch').mockImplementation(async(_url,options)=>{
  if(options?.method!=='PUT')return new Response(JSON.stringify(initial));
  const body=JSON.parse(String(options.body));writes.push(body);
  if(writes.length===1)return new Promise<Response>(resolve=>{finishFirst=resolve;});
  return new Response(JSON.stringify({revision:'third',programs:body.programs}));
 });
 render(<Notifications><Harness/></Notifications>);
 fireEvent.click(await screen.findByRole('treeitem',{name:'程序 control'}));
 const timeout=screen.getByLabelText('启动超时（毫秒）');
 fireEvent.change(timeout,{target:{value:'4000'}});
 await waitFor(()=>expect(writes).toHaveLength(1));
 fireEvent.change(timeout,{target:{value:'5000'}});
 finishFirst!(new Response(JSON.stringify({revision:'second',programs:writes[0].programs})));
 await waitFor(()=>expect(writes).toHaveLength(2));
 expect(timeout).toHaveValue(5000);
 expect(writes[1]).toMatchObject({revision:'second',programs:[{startup_timeout_ms:5000}]});
});

// 未完成的配置保留本地，重新打开后恢复，填完整后自动同步，无需保存动作。
test('restores incomplete local changes and syncs after completing them',async()=>{
 const fetcher=vi.spyOn(globalThis,'fetch').mockImplementation(async(_url,options)=>new Response(JSON.stringify(options?.method==='PUT'?{revision:'second',programs:JSON.parse(String(options.body)).programs}:initial)));
 const view=render(<Notifications><Harness/></Notifications>);
 fireEvent.click(await screen.findByRole('button',{name:'添加程序'}));
 const input=await screen.findByLabelText('程序标识');fireEvent.change(input,{target:{value:'vision'}});fireEvent.keyDown(input,{key:'Enter'});
 expect(screen.queryByText('请填写可执行文件的绝对路径')).not.toBeInTheDocument();
 view.unmount();
 render(<Notifications><Harness/></Notifications>);
 fireEvent.click(await screen.findByRole('treeitem',{name:'程序 vision'}));
 expect(screen.getByLabelText('可执行文件')).toHaveValue('');
 expect(fetcher.mock.calls.filter(([,options])=>options?.method==='PUT')).toHaveLength(0);
 fireEvent.change(screen.getByLabelText('可执行文件'),{target:{value:'/usr/bin/sleep'}});
 await waitFor(()=>expect(fetcher.mock.calls.filter(([,options])=>options?.method==='PUT')).toHaveLength(1));
});

// 宿主文件方式自动保存程序/配置声明，隔离路径由后端生成，源配置不回显。
test('configures host executable and configuration without manual sandbox paths',async()=>{
 const writes:ProgramDocument[]=[];
 vi.spyOn(globalThis,'fetch').mockImplementation(async(_url,options)=>{
  if(options?.method==='PUT'){const body=JSON.parse(String(options.body));writes.push(body);return new Response(JSON.stringify({revision:'next',programs:body.programs}));}
  return new Response(JSON.stringify(initial));
 });
 render(<Notifications><Harness/></Notifications>);
 fireEvent.click(await screen.findByRole('treeitem',{name:'程序 control'}));
 fireEvent.mouseDown(screen.getByLabelText('启动方式'));fireEvent.click(await screen.findByRole('option',{name:'本机文件'}));
 fireEvent.change(screen.getByLabelText('程序文件'),{target:{value:'/tmp/control'}});
 fireEvent.change(screen.getByLabelText('配置文件'),{target:{value:'/tmp/control.json'}});
 fireEvent.change(screen.getByLabelText('附加参数'),{target:{value:'--log\ninfo'}});
 await waitFor(()=>expect(writes.length).toBeGreaterThan(0));
 expect(writes.at(-1)?.programs[0].native_launch).toEqual({executable:'/tmp/control',configuration:'/tmp/control.json',arguments:['--log','info']});
 expect(screen.queryByText('/opt/robot/programs/control/executable')).not.toBeInTheDocument();
});

test('a saved program menu offers only the supported entry actions',async()=>{
 vi.spyOn(globalThis,'fetch').mockResolvedValue(Response.json(initial));
 render(<Notifications><Harness/></Notifications>);
 expect(await screen.findByRole('button',{name:'添加程序'})).toBeEnabled();
 fireEvent.contextMenu(screen.getByRole('treeitem',{name:'程序 control'}));
 expect(screen.getAllByRole('menuitem')).toHaveLength(2);
 expect(screen.getByRole('menuitem',{name:'修改启动入口'})).toBeInTheDocument();
 expect(screen.getByRole('menuitem',{name:'删除程序'})).toBeInTheDocument();
});
