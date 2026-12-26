import * as Effect from 'effect/Effect';
import {CatalogUpdates} from '@/application/catalog';
import {useScoped} from '@/ui/useScoped';
import {afterEach,expect,test,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor,within} from '../../fixtures/render';
import RobotLibraryMenu from '@/robots/RobotLibraryMenu';
import {Notifications} from '@/ui/notifications';
import type {Definition} from '@/api';
const robot={definition_id:'infantry',version:'1'} as Definition;
afterEach(()=>{cleanup();vi.restoreAllMocks();});
function WatchDirectory({changed}: {changed: () => void}) {
  useScoped(() => Effect.flatMap(CatalogUpdates, catalog => catalog.listen(event =>
    event.type === 'robots' ? Effect.sync(changed) : Effect.void)), [changed]);
  return null;
}
function setup(loaded=false,scenes:unknown[]=[]){
 const refresh=vi.fn(),writes:unknown[]=[];
 vi.spyOn(globalThis,'fetch').mockImplementation(async(_url,options)=>{if(options?.method==='POST'||options?.method==='DELETE'){writes.push({method:options.method,...JSON.parse(String(options.body))});return new Response('{}');}return new Response(JSON.stringify({revision:'r1',loaded,scenes}));});
 render(<Notifications><WatchDirectory changed={refresh}/><RobotLibraryMenu robots={[robot]} busy={false}>{(context,create)=><><button onClick={create}>new</button><div onContextMenu={e=>context(e,'infantry:1')}>card</div></>}</RobotLibraryMenu></Notifications>);
 return {refresh,writes};
}
// 空白创建不携带复制来源。
test('creates blank robot without a source',async()=>{const {writes,refresh}=setup();fireEvent.click(screen.getByText('new'));const dialog=screen.getByRole('dialog');fireEvent.change(within(dialog).getByLabelText('机器人名称'),{target:{value:'sentry'}});fireEvent.click(within(dialog).getByRole('button',{name:'仅创建空白草稿'}));await waitFor(()=>expect(refresh).toHaveBeenCalledOnce());expect(writes).toEqual([{method:'POST',name:'sentry',version:'1.0.0'}]);});
// 引用预检展示具体场景，并禁止确认删除。
test('explains saved scene references before deletion',async()=>{const {writes}=setup(false,[{project:'arena',scene:'ordinary',instance:'red'}]);fireEvent.contextMenu(screen.getByText('card'));fireEvent.click(screen.getByRole('menuitem',{name:'删除机器人'}));const dialog=await screen.findByRole('dialog');expect(within(dialog).getByText('arena · ordinary · red')).toBeVisible();expect(within(dialog).getByRole('button',{name:'删除'})).toBeDisabled();expect(writes).toEqual([]);});
// 无引用时确认删除使用预检修订，防止覆盖并发编辑。
test('deletes unreferenced robot with revision',async()=>{const {writes,refresh}=setup();fireEvent.contextMenu(screen.getByText('card'));fireEvent.click(screen.getByRole('menuitem',{name:'删除机器人'}));const dialog=await screen.findByRole('dialog');fireEvent.click(within(dialog).getByRole('button',{name:'删除'}));await waitFor(()=>expect(refresh).toHaveBeenCalledOnce());expect(writes).toEqual([{method:'DELETE',revision:'r1'}]);});
// 已加载的机器人即使停止，也不能直接删除。
test('blocks removal from loaded runtime',async()=>{setup(true);fireEvent.contextMenu(screen.getByText('card'));fireEvent.click(screen.getByRole('menuitem',{name:'删除机器人'}));const dialog=await screen.findByRole('dialog');expect(within(dialog).getByText(/当前运行工作区已加载/)).toBeVisible();expect(within(dialog).getByRole('button',{name:'删除'})).toBeDisabled();});

// 只有显式复制才发送来源身份。
test('copies a robot only through the copy action',async()=>{const {writes,refresh}=setup();fireEvent.contextMenu(screen.getByText('card'));fireEvent.click(screen.getByRole('menuitem',{name:'复制为新机器人'}));const dialog=await screen.findByRole('dialog');fireEvent.change(within(dialog).getByLabelText('机器人名称'),{target:{value:'copy'}});fireEvent.click(within(dialog).getByRole('button',{name:'创建'}));await waitFor(()=>expect(refresh).toHaveBeenCalledOnce());expect(writes).toEqual([{method:'POST',name:'copy',version:'1.0.0',source:'infantry:1'}]);});

vi.mock('@/robots/RobotModel',()=>({default:()=> <div>模型预览</div>}));
test('steps from a new identity to the model joints without copying a robot',async()=>{
 const onAssembly=vi.fn();
 const model='test/model/Test.proto';
 const fetch=vi.spyOn(globalThis,'fetch').mockImplementation(async(_url,opts)=>new Response(JSON.stringify(opts?.method==='POST'?{}:[
  {id:model,drives:1,visual:{url:'/test.glb',poster:'',up_axis:'Z',triangles:1,nodes:[],hinges:[{name:'wheel',axis:[1,0,0],anchor:[0,0,0],passive:false}]}}
 ])));
 render(<Notifications><RobotLibraryMenu robots={[]} busy={false} onAssembly={onAssembly}>
  {(_,begin)=><button onClick={begin}>new</button>}</RobotLibraryMenu></Notifications>);
 fireEvent.click(screen.getByText('new'));
 fireEvent.change(screen.getByLabelText('机器人名称'),{target:{value:'rig'}});
 fireEvent.click(screen.getByText('下一步 · 选择模型'));
 fireEvent.click(screen.getByText('或从已有模型中选择'));
 fireEvent.click(await screen.findByText(/Test.proto/));
 fireEvent.click(screen.getByText('下一步 · 核对关节'));
 expect(screen.getByText(/wheel · 驱动/)).toBeVisible();
 fireEvent.click(screen.getByText('上一步'));
 fireEvent.click(screen.getByText('下一步 · 核对关节'));
 fireEvent.click(screen.getByText('创建并配置接口'));
 await waitFor(()=>expect(onAssembly).toHaveBeenCalledWith('rig:1.0.0'));
 expect(JSON.parse(String(fetch.mock.calls.at(-1)?.[1]?.body))).toEqual({model,name:'rig',version:'1.0.0'});
});

test('uploads a local STP and submits only its generated model id',async()=>{
 const file=new File(['ISO-10303-21;'],'装配.STP');
 const choice={id:'uploads/test/Imported.proto',drives:0,visual:{url:'/upload.glb',poster:'',up_axis:'Z',nodes:['Part_1'],triangles:12,cad_format:'step',size_m:[.1,.2,.3],hinges:[]}};
 const fetch=vi.spyOn(globalThis,'fetch').mockResolvedValueOnce(new Response(JSON.stringify(choice))).mockResolvedValueOnce(new Response('{}'));
 const done=vi.fn();
 render(<Notifications><WatchDirectory changed={done}/><RobotLibraryMenu robots={[]} busy={false}>
  {(_,begin)=><button onClick={begin}>new</button>}</RobotLibraryMenu></Notifications>);
 fireEvent.click(screen.getByText('new'));
 fireEvent.change(screen.getByLabelText('机器人名称'),{target:{value:'rig'}});
 fireEvent.click(screen.getByText('下一步 · 选择模型'));
 fireEvent.change(screen.getByLabelText('上传 3D 模型'),{target:{files:[file]}});
 expect(await screen.findByText(/100 × 200 × 300 mm/)).toBeVisible();
 expect(fetch.mock.calls[0][0]).toBe('/api/v1/robot-models/upload/step/mm');
 expect(fetch.mock.calls[0][1]?.body).toBe(file);
 fireEvent.click(screen.getByText('下一步 · 核对部件'));
 fireEvent.click(screen.getByText('创建并配置接口'));
 await waitFor(()=>expect(done).toHaveBeenCalledOnce());
 expect(JSON.parse(String(fetch.mock.calls[1][1]?.body)).model).toBe(choice.id);
});
