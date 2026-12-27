import {afterEach,beforeEach,expect,test,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor,within} from '../../fixtures/render';
import {menuDevice} from '../../fixtures/menu';
import {useVariantEditor} from '@/robots/useVariantEditor';
import {Notifications} from '@/ui/notifications';
import type {Definition,RobotVariant} from '@/api';
const definition={definition_id:'fixture',version:'1',motors:[],programs:[],imus:[],remotes:[],can_buses:[],serial_ports:[]} as unknown as Definition;
const base:RobotVariant={id:'default',revision:'base',prototype:'Base.proto',visual:null,spec:{name:'默认配置',colors:{chassis:'#111111'},motors:{drive:'DJI_M3508'}}};
const custom:RobotVariant={...base,id:'custom',revision:'r1',prototype:'Custom.proto',spec:{...base.spec,name:'自定义'}};
const extras = Array.from({length:5}, (_, i): RobotVariant => ({
 ...base, id:'extra-' + i, spec:{...base.spec, name:'配置 ' + i},
}));
function Harness(){const editor=useVariantEditor(definition);return <>{editor.toolbar}<button onClick={editor.reload}>刷新程序</button><input aria-label="颜色测试" value={editor.spec?.colors.chassis||''} onChange={e=>editor.patch({colors:{chassis:e.target.value}})}/></>}
beforeEach(()=>{const data=new Map<string,string>();Object.defineProperty(window,'localStorage',{configurable:true,value:{getItem:(key:string)=>data.get(key)??null,setItem:(key:string,value:string)=>{data.set(key,value);},removeItem:(key:string)=>data.delete(key)}});});
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();});
async function selectCustom(){await waitFor(()=>expect(screen.getByLabelText('PROTO')).toBeEnabled());fireEvent.click(screen.getByLabelText('PROTO'));fireEvent.click(await screen.findByRole('button',{name:'自定义'}));fireEvent.keyDown(screen.getByRole('dialog',{name:'PROTO 管理'}),{key:'Escape'});await waitFor(()=>expect(screen.queryByRole('dialog',{name:'PROTO 管理'})).not.toBeInTheDocument());}

test('adds a named PROTO from the base, selects it and remembers it on reload',async()=>{
 const existing={...custom,spec:{...custom.spec,colors:{chassis:'#ff0000'},removed_components:['motor:drive']}};
 const saved:RobotVariant[]=[base,existing,...extras];
 const fetcher=vi.spyOn(globalThis,'fetch').mockImplementation(async(url,options)=>{
  if(options?.method==='PUT'){
   const variant={...custom,id:String(url).split('/').pop()!,revision:'new',spec:JSON.parse(String(options.body)).spec};
   saved.push(variant);
   return new Response(JSON.stringify(variant));
  }
  return new Response(JSON.stringify(saved));
 });
 const view=render(<Notifications><Harness/></Notifications>);await selectCustom();
 fireEvent.click(screen.getByLabelText('PROTO'));
 const panel=within(await screen.findByRole('dialog',{name:'PROTO 管理'}));
 fireEvent.change(panel.getByLabelText('搜索 PROTO'),{target:{value:'自定义'}});
 const add=panel.getByRole('button',{name:'添加 PROTO'});
 expect(add.closest('footer')?.previousElementSibling).toBe(panel.getByRole('list',{name:'PROTO 列表'}));
 fireEvent.click(add);
 const dialog=within(await screen.findByRole('dialog',{name:'新建 PROTO'}));
 const create=dialog.getByRole('button',{name:'创建'});
 expect(create).toBeDisabled();
 expect(dialog.getByLabelText('来源配置')).toHaveValue('default');
 fireEvent.change(dialog.getByLabelText(/PROTO 名称/),{target:{value:'  标准配置 B  '}});
 fireEvent.click(create);
 await waitFor(()=>expect(screen.queryByRole('dialog',{name:'新建 PROTO'})).not.toBeInTheDocument());
 await waitFor(()=>expect(screen.getByLabelText('PROTO')).toHaveTextContent('标准配置 B'));
 expect(panel.getByRole('button',{name:'标准配置 B'})).toHaveClass('Mui-selected');
 const writes=fetcher.mock.calls.filter(([,o])=>o?.method==='PUT');
 expect(writes).toHaveLength(1);
 expect(writes[0][0]).toMatch(/^\/api\/v1\/definitions\/fixture%3A1\/variants\/variant-/);
 expect(JSON.parse(String(writes[0][1]?.body))).toEqual({revision:null,spec:{...base.spec,name:'标准配置 B'}});
 view.unmount();
 render(<Notifications><Harness/></Notifications>);
 await waitFor(()=>expect(screen.getByLabelText('PROTO')).toHaveTextContent('标准配置 B'));
});

test('cancels without writing and keeps the chosen source and name after a failed creation',async()=>{
 const existing={...custom,spec:{...custom.spec,colors:{chassis:'#ff0000'},removed_components:['motor:drive']}};
 const fetcher=vi.spyOn(globalThis,'fetch').mockImplementation(async(_url,options)=>new Response(JSON.stringify(options?.method==='PUT'?{message:'fixture rejection'}:[base,existing]),{status:options?.method==='PUT'?400:200}));
 render(<Notifications><Harness/></Notifications>);
 await waitFor(()=>expect(screen.getByLabelText('PROTO')).toBeEnabled());
 fireEvent.click(screen.getByLabelText('PROTO'));
 const panel=within(await screen.findByRole('dialog',{name:'PROTO 管理'}));
 expect(panel.queryByLabelText('搜索 PROTO')).not.toBeInTheDocument();
 expect(panel.getByRole('button',{name:'默认配置'})).toHaveAttribute('aria-current','true');
 fireEvent.click(panel.getByRole('button',{name:'添加 PROTO'}));
 let dialog=within(await screen.findByRole('dialog',{name:'新建 PROTO'}));
 fireEvent.change(dialog.getByLabelText(/PROTO 名称/),{target:{value:'取消项'}});
 fireEvent.click(dialog.getByRole('button',{name:'取消'}));
 expect(screen.queryByRole('dialog',{name:'新建 PROTO'})).not.toBeInTheDocument();
 expect(fetcher.mock.calls.filter(([,o])=>o?.method==='PUT')).toHaveLength(0);
 fireEvent.click(panel.getByRole('button',{name:'添加 PROTO'}));
 dialog=within(await screen.findByRole('dialog',{name:'新建 PROTO'}));
 fireEvent.change(dialog.getByLabelText(/PROTO 名称/),{target:{value:'a'.repeat(65)}});
 expect(dialog.getByRole('button',{name:'创建'})).toBeDisabled();
 fireEvent.change(dialog.getByLabelText(/PROTO 名称/),{target:{value:'待重试配置'}});
 fireEvent.change(dialog.getByLabelText('来源配置'),{target:{value:existing.id}});
 fireEvent.click(dialog.getByRole('button',{name:'创建'}));
 expect(await dialog.findByRole('alert')).toHaveTextContent(/创建 PROTO 失败.*fixture rejection/);
 expect(dialog.getByLabelText(/PROTO 名称/)).toHaveValue('待重试配置');
 expect(dialog.getByLabelText('来源配置')).toHaveValue(existing.id);
 expect(dialog.getByRole('button',{name:'创建'})).toBeEnabled();
 const writes=fetcher.mock.calls.filter(([,o])=>o?.method==='PUT');
 expect(writes).toHaveLength(1);
 expect(JSON.parse(String(writes[0][1]?.body))).toEqual({revision:null,spec:{...existing.spec,name:'待重试配置'}});
 expect(screen.getByLabelText('PROTO')).toHaveTextContent('默认配置');
});

// 通过右键复制和内联命名新建，原默认配置不写入，创建后修改自动保存。
test('copies a variant with inline naming and automatically saves edits',async()=>{
 const fetcher=vi.spyOn(globalThis,'fetch').mockImplementation(async(_url,options)=>{if(options?.method==='PUT'){const body=JSON.parse(String(options.body));return new Response(JSON.stringify({...custom,id:String(_url).split('/').pop(),revision:body.revision?'r2':'r1',spec:body.spec}));}return new Response(JSON.stringify([base]));});
 render(<Notifications><Harness/></Notifications>);
 await waitFor(()=>expect(screen.getByLabelText('PROTO')).toBeEnabled());fireEvent.contextMenu(screen.getByLabelText('PROTO'));
 fireEvent.click(await screen.findByRole('menuitem',{name:'复制为新 PROTO'}));
 fireEvent.change(await screen.findByLabelText('PROTO 名称'),{target:{value:'红色配置'}});fireEvent.keyDown(screen.getByLabelText('PROTO 名称'),{key:'Enter'});
 await waitFor(()=>expect(screen.getByLabelText('PROTO')).toHaveTextContent('红色配置'));fireEvent.keyDown(screen.getByRole('dialog',{name:'PROTO 管理'}),{key:'Escape'});
 fireEvent.change(screen.getByLabelText('颜色测试'),{target:{value:'#ff0000'}});
 await waitFor(()=>expect(fetcher.mock.calls.filter(([,o])=>o?.method==='PUT')).toHaveLength(2),{timeout:3000});
 expect(fetcher.mock.calls.filter(([,o])=>o?.method==='PUT').every(([url])=>!String(url).endsWith('/default'))).toBe(true);
 expect(screen.queryByRole('button',{name:'保存'})).not.toBeInTheDocument();
});
// 冲突后保留本地草稿并停止重写，防止覆盖其他页面的型号或颜色修改。
test('retains local edits after conflict and stops writes',async()=>{
 const fetcher=vi.spyOn(globalThis,'fetch').mockImplementation(async(_url,options)=>new Response(JSON.stringify(options?.method==='PUT'?{message:'variant revision conflict'}:[base,custom]),{status:options?.method==='PUT'?400:200}));
 render(<Notifications><Harness/></Notifications>);await selectCustom();
 fireEvent.change(screen.getByLabelText('颜色测试'),{target:{value:'#00ff00'}});
 await screen.findByText(/自动保存失败.*variant revision conflict/);
 expect(screen.getByLabelText('颜色测试')).toHaveValue('#00ff00');
 expect(JSON.parse(localStorage.getItem('definitions/fixture%3A1/variants/custom')!).spec.colors.chassis).toBe('#00ff00');
 await new Promise(resolve=>setTimeout(resolve,800));
 expect(fetcher.mock.calls.filter(([,o])=>o?.method==='PUT')).toHaveLength(1);
});
// 非冲突校验错误可以直接更正并重试；不要求用户丢弃整个PROTO草稿。
test('an outdated cached PROTO keeps its original revision after another edit', async () => {
 const key = 'definitions/fixture%3A1/variants/custom';
 localStorage.setItem(key, JSON.stringify({revision:'older', spec:{...custom.spec, colors:{chassis:'#010203'}}}));
 const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json([base, custom]));
 const view = render(<Notifications><Harness/></Notifications>);
 await selectCustom();
 expect(screen.getByLabelText('颜色测试')).toHaveValue('#010203');
 fireEvent.change(screen.getByLabelText('颜色测试'), {target:{value:'#112233'}});
 view.unmount();
 expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({
  revision:'older', spec:{colors:{chassis:'#112233'}},
 });
 expect(fetcher.mock.calls.filter(([,options]) => options?.method === 'PUT')).toHaveLength(0);
});

test('saves corrected input after a validation rejection',async()=>{
 const fetcher=vi.spyOn(globalThis,'fetch').mockImplementation(async(_url,options)=>{if(options?.method==='PUT'){const body=JSON.parse(String(options.body));if(body.spec.colors.chassis==='#badbad')return new Response(JSON.stringify({message:'invalid configuration'}),{status:400});return new Response(JSON.stringify({...custom,revision:'r2',spec:body.spec}));}return new Response(JSON.stringify([base,custom]));});
 render(<Notifications><Harness/></Notifications>);await selectCustom();
 fireEvent.change(screen.getByLabelText('颜色测试'),{target:{value:'#badbad'}});await screen.findByText(/自动保存失败.*invalid configuration/);
 fireEvent.change(screen.getByLabelText('颜色测试'),{target:{value:'#123456'}});
 await waitFor(()=>expect(fetcher.mock.calls.filter(([,o])=>o?.method==='PUT')).toHaveLength(2),{timeout:3000});
 await waitFor(()=>expect(localStorage.getItem('definitions/fixture%3A1/variants/custom')).toBeNull());
});
// 管理面板支持搜索、行内重命名与自动保存；不打开独立输入弹窗。
test('searches and renames PROTO within the management panel',async()=>{
 const fetcher=vi.spyOn(globalThis,'fetch').mockImplementation(async(_url,options)=>new Response(JSON.stringify(options?.method==='PUT'?{...custom,revision:'r2',spec:JSON.parse(String(options.body)).spec}:[base,custom,...extras])));
 render(<Notifications><Harness/></Notifications>);
 await waitFor(()=>expect(screen.getByLabelText('PROTO')).toBeEnabled());fireEvent.click(screen.getByLabelText('PROTO'));
 const panel=await screen.findByRole('dialog',{name:'PROTO 管理'});
 fireEvent.change(screen.getByLabelText('搜索 PROTO'),{target:{value:'自定义'}});
 expect(screen.queryByRole('button',{name:'默认配置'})).not.toBeInTheDocument();
 fireEvent.click(screen.getByLabelText('管理 PROTO 自定义'));
 fireEvent.click(await screen.findByRole('menuitem',{name:'重命名'}));
 const input=await screen.findByLabelText('PROTO 名称');expect(panel.contains(input)).toBe(true);
 fireEvent.change(input,{target:{value:'轻量配置'}});fireEvent.keyDown(input,{key:'Enter'});
 await waitFor(()=>expect(fetcher.mock.calls.some(([,o])=>o?.method==='PUT'&&JSON.parse(String(o.body)).spec.name==='轻量配置')).toBe(true),{timeout:3000});
 expect(screen.getAllByRole('dialog')).toHaveLength(1);
});

test('touch PROTO actions page back to the selected row and transfer focus to inline naming', async () => {
  menuDevice(1024, true);
  const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json([base, custom]));
  render(<Notifications><Harness/></Notifications>);
  await waitFor(() => expect(screen.getByLabelText('PROTO')).toBeEnabled());
  fireEvent.click(screen.getByLabelText('PROTO'));
  const panel = within(await screen.findByRole('dialog', {name:'PROTO 管理'}));
  const manage = () => panel.getByRole('button', {name:'管理 PROTO 自定义'});
  fireEvent.click(manage());
  expect(panel.queryByRole('list')).toBeNull();
  expect(panel.getByRole('menuitem', {name:'返回'})).toHaveTextContent('自定义');
  fireEvent.keyDown(panel.getByRole('menu'), {key:'ArrowLeft'});
  expect(manage()).toHaveFocus();
  fireEvent.click(manage());
  fireEvent.click(panel.getByRole('menuitem', {name:'重命名'}));
  const name = await panel.findByLabelText('PROTO 名称');
  expect(name).toHaveFocus();
  expect(name).toHaveValue('自定义');
  fireEvent.keyDown(name, {key:'Escape'});
  fireEvent.click(manage());
  fireEvent.click(panel.getByRole('menuitem', {name:'复制为新 PROTO'}));
  expect(await panel.findByLabelText('PROTO 名称')).toHaveFocus();
  expect(fetcher.mock.calls.some(([, options]) => options?.method === 'PUT')).toBe(false);
});

// 删除当前PROTO后切回基础模型，基础PROTO不可删除；不发送额外保存覆盖。
test('deletes selected PROTO and returns to base configuration',async()=>{
 const fetcher=vi.spyOn(globalThis,'fetch').mockImplementation(async(_url,options)=>new Response(JSON.stringify(options?.method==='DELETE'?{deleted:true}:[base,custom])));
 render(<Notifications><Harness/></Notifications>);await selectCustom();
 fireEvent.contextMenu(screen.getByLabelText('PROTO'));fireEvent.click(await screen.findByRole('menuitem',{name:'删除 PROTO'}));
 await screen.findByText('PROTO 已删除');await waitFor(()=>expect(screen.getByLabelText('PROTO')).toHaveTextContent('默认配置'));
 const call=fetcher.mock.calls.find(([,o])=>o?.method==='DELETE');expect(call?.[0]).toBe('/api/v1/definitions/fixture%3A1/variants/custom');expect(JSON.parse(String(call?.[1]?.body))).toEqual({revision:'r1'});
 fireEvent.contextMenu(screen.getByLabelText('PROTO'));
 expect(await screen.findByRole('menuitem',{name:'复制为新 PROTO'})).toBeInTheDocument();
 expect(screen.queryByRole('menuitem',{name:'删除 PROTO'})).not.toBeInTheDocument();
 expect(screen.queryByRole('menuitem',{name:'重命名'})).not.toBeInTheDocument();
});

// 后端重排字段、补默认值或省略空映射后，采纳保存结果，避免无编辑时循环写快照。
test('adopts normalized saved configuration without repeating writes',async()=>{
 const initial={...custom,spec:{...custom.spec,parts:{},entries:{}}};
 const fetcher=vi.spyOn(globalThis,'fetch').mockImplementation(async(_url,options)=>{
  if(options?.method==='PUT'){
   const spec=JSON.parse(String(options.body)).spec;
   return new Response(JSON.stringify({...custom,revision:'r2',spec:{motors:spec.motors,colors:spec.colors,name:spec.name}}));
  }
  return new Response(JSON.stringify([base,initial]));
 });
 render(<Notifications><Harness/></Notifications>);await selectCustom();
 fireEvent.change(screen.getByLabelText('颜色测试'),{target:{value:'#123456'}});
 await waitFor(()=>expect(fetcher.mock.calls.filter(([,o])=>o?.method==='PUT')).toHaveLength(1));
 await new Promise(resolve=>setTimeout(resolve,1500));
 expect(fetcher.mock.calls.filter(([,o])=>o?.method==='PUT')).toHaveLength(1);
 expect(localStorage.getItem('definitions/fixture%3A1/variants/custom')).toBeNull();
 fireEvent.change(screen.getByLabelText('颜色测试'),{target:{value:'#654321'}});
 await waitFor(()=>expect(fetcher.mock.calls.filter(([,o])=>o?.method==='PUT')).toHaveLength(2));
});

// 选择全局自定义型号时复制参数进PROTO；后续编辑不替换已经冻结的型号参数。
test('freezes custom device parameters when selecting a model',async()=>{
 const model={name:'CustomDrive',protocol:'dji_grouped',command_mode:'torque',command_limit:1234,reduction:42,torque_nm_at_limit:6,parameter_source:'fixture',parameters:{encoder_counts:8192},read_only:false};
 let saved=custom;
 vi.spyOn(globalThis,'fetch').mockImplementation(async(_,options)=>{if(options?.method==='PUT'){saved={...custom,revision:'r2',spec:JSON.parse(String(options.body)).spec};return new Response(JSON.stringify(saved));}return new Response(JSON.stringify([base,saved]));});
 function ModelHarness(){const editor=useVariantEditor(definition,[model]);return <>{editor.toolbar}<button onClick={()=>editor.patch({motors:{drive:'CustomDrive'}})}>选择型号</button></>;}
 render(<Notifications><ModelHarness/></Notifications>);await selectCustom();fireEvent.click(screen.getByRole('button',{name:'选择型号'}));await waitFor(()=>expect(saved.spec.device_models?.[0]).toMatchObject({name:'CustomDrive',reduction:42}),{timeout:3000});expect(saved.spec.device_models?.[0]).not.toHaveProperty('read_only');
});


test('program refresh waits for the outstanding PROTO save and keeps the server revision', async () => {
  let latest = custom;
  let finish!: () => void;
  const saved = new Promise<void>(resolve => { finish = resolve; });
  const writes: string[] = [];
  let reads = 0;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, options) => {
    if (options?.method !== 'PUT') {
      reads++;
      return Response.json([base, latest]);
    }
    const body = JSON.parse(String(options.body));
    writes.push(body.revision);
    await saved;
    latest = {...latest, spec:body.spec, revision:'r' + (writes.length + 1)};
    return Response.json(latest);
  });
  render(<Notifications><Harness/></Notifications>);
  await selectCustom();
  const color = screen.getByLabelText('颜色测试');
  fireEvent.change(color, {target:{value:'#abcdef'}});
  await waitFor(() => expect(writes).toEqual(['r1']), {timeout:3000});
  const initial = reads;
  fireEvent.click(screen.getByText('刷新程序'));
  expect(reads).toBe(initial);
  expect(color).toHaveValue('#abcdef');
  finish();
  await waitFor(() => expect(reads).toBe(initial + 1));
  await waitFor(() => expect(screen.queryByText('正在保存')).not.toBeInTheDocument());
  expect(color).toHaveValue('#abcdef');
  fireEvent.change(color, {target:{value:'#fedcba'}});
  await waitFor(() => expect(writes).toEqual(['r1', 'r2']), {timeout:3000});
});
