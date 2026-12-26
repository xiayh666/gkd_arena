import {afterEach,expect,test,vi}from 'vitest';
import {cleanup,render,screen,waitFor,fireEvent}from '@testing-library/react';
import NavigationView from '@/navigation/NavigationView';
import type {Robot}from '@/api';
vi.mock('@/navigation/NavigationMap',()=>({default:({snapshot}:any)=><output aria-label="地图输出">{snapshot?.sequence??'empty'}</output>}));
const robot=(id:string)=>({instance_id:id,programs:[{id:'navigation'}]}as Robot);
const grid={origin:[0,0],width:1,height:1,resolution:.05,data:[0]};
const data={available:true,reason:'',runtime_generation:'one',snapshot:{state:'tracking',sequence:12,grid:grid,trajectory:[],pointcloud:[]}};
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
// 切车后即使新请求尚未返回，也不能显示上一台机器人的地图。
test('clears previous robot output immediately while next request is pending',async()=>{
 vi.stubGlobal('fetch',vi.fn().mockResolvedValueOnce({ok:true,json:async()=>data}).mockImplementation(()=>new Promise(()=>{})));
 const view=render(<NavigationView sceneId="scene" robots={[robot('a')]}/>);
 await waitFor(()=>expect(screen.getByLabelText('地图输出')).toHaveTextContent('12'));
 view.rerender(<NavigationView sceneId="scene" robots={[robot('b')]}/>);
 expect(screen.getByLabelText('地图输出')).toHaveTextContent('empty');
});
// 停靠标签隐藏时停止读取，恢复显示才请求最新结果。
test('does not poll a hidden navigation tab',async()=>{
 const fetch=vi.fn().mockResolvedValue({ok:true,json:async()=>data});vi.stubGlobal('fetch',fetch);
 const view=render(<NavigationView sceneId="scene" robots={[robot('a')]} active={false}/>);expect(fetch).not.toHaveBeenCalled();
 view.rerender(<NavigationView sceneId="scene" robots={[robot('a')]} active/>);
 await waitFor(()=>expect(fetch).toHaveBeenCalledTimes(1));
 view.rerender(<NavigationView sceneId="scene" robots={[robot('a')]} active={false}/>);
 expect(screen.getByLabelText('地图输出')).toHaveTextContent('empty');
});
// 服务端撤销当前结果后，当前机器人也必须立即去掉旧图。
test('withdraws the current map when the source becomes stale',async()=>{
 vi.stubGlobal('fetch',vi.fn().mockResolvedValueOnce({ok:true,json:async()=>data}).mockResolvedValue({ok:true,json:async()=>({available:false,reason:'waiting_or_stale',snapshot:null,runtime_generation:null})}));
 render(<NavigationView sceneId="scene" robots={[robot('a')]}/>);
 await waitFor(()=>expect(screen.getByLabelText('地图输出')).toHaveTextContent('12'));
 await waitFor(()=>expect(screen.getByLabelText('地图输出')).toHaveTextContent('empty'));
});
// HTTP请求挂起时主动超时撤销旧图，不能无限保留上一次结果。
test('withdraws output when the next HTTP request hangs',async()=>{
 vi.stubGlobal('fetch',vi.fn().mockResolvedValueOnce({ok:true,json:async()=>data}).mockImplementation((_url,options)=>new Promise((_resolve,reject)=>{options.signal.addEventListener('abort',()=>reject(new DOMException('aborted','AbortError')));})));
 render(<NavigationView sceneId="scene" robots={[robot('a')]}/>);
 await waitFor(()=>expect(screen.getByLabelText('地图输出')).toHaveTextContent('12'));
 await waitFor(()=>expect(screen.getByLabelText('地图输出')).toHaveTextContent('empty'),{timeout:3000});
});

// 对照展示真正的模型帧与耗时；停更后必须同步去掉模型统计。
test('shows live denoise frame metadata and withdraws it when the source is stale',async()=>{
 const pair={sequence:11,time_ns:900000000,generation:[1],resets:0,source_epoch:1,raw_grid:grid,grid:grid,raw_hit_cells:100,kept_hit_cells:91,removed_cells:9,model_sha256:'e2eed92b'.padEnd(64,'0'),threshold:.2,evidence_points:4321,timings_ms:{features:11,network:3,total:15}};
 const fixture={...data,snapshot:{...data.snapshot,generation:[1],time_ns:1000000000,source_epoch:1,resets:0,denoise:{state:'ready',result:pair}}};
 vi.stubGlobal('fetch',vi.fn().mockResolvedValueOnce({ok:true,json:async()=>fixture}).mockResolvedValue({ok:true,json:async()=>({available:false,snapshot:null})}));
 render(<NavigationView sceneId="scene" robots={[robot('a')]}/>);
 fireEvent.click(screen.getByRole('button',{name:'降噪对照'}));
 await screen.findByText('对照帧 #11 · 0.90 s');
 expect(screen.getByText('命中 100 → 保留 91 · 撤销 9 格')).toBeVisible();
 expect(screen.getByText(/模型 D2/)).toHaveTextContent('三维证据 4321 点');
 await waitFor(()=>expect(screen.queryByText(/对照帧 #11/)).not.toBeInTheDocument());
});
