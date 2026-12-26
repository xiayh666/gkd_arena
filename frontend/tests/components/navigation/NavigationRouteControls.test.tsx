import {afterEach,beforeEach,expect,test,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import NavigationRouteControls from '@/navigation/NavigationRouteControls';
import type {NavigationResult} from '@/navigation/navigation-view';
const value={available:true,runtime_generation:'runtime-one',snapshot:{state:'tracking',generation:Array(16).fill(1),source_epoch:7,resets:0,grid:{},support_grid:{},planning:{state:'idle'}}} as NavigationResult;

// SAC 使用运行约束而非 MPPI 采样权重，必须明确显示真实控制器。
test('shows SAC constraints and hides MPPI-only tuning and sample diagnostics',()=>{
 const live={...value,snapshot:{...value.snapshot!,planning:{state:'idle',sampling:'sac_mecanum_pretrained'}}} as NavigationResult;
 render(<NavigationRouteControls robot="sentry-1" value={live} route={[]} setRoute={()=>{}} editing={false} setEditing={()=>{}}/>);
 expect(screen.getByText('SAC 策略')).toBeVisible();
 fireEvent.click(screen.getByRole('tab',{name:'SAC'}));
 expect(screen.getByRole('spinbutton',{name:'速度上限'})).toBeVisible();
 expect(screen.queryByRole('spinbutton',{name:'采样数量'})).not.toBeInTheDocument();
 expect(screen.queryByRole('spinbutton',{name:'避障权重'})).not.toBeInTheDocument();
 expect(screen.queryByRole('spinbutton',{name:'前瞻上限'})).not.toBeInTheDocument();
 fireEvent.click(screen.getByRole('tab',{name:'诊断'}));
 expect(screen.queryByText('有效样本量')).not.toBeInTheDocument();
 expect(screen.getByText('SAC 每帧输出速度；图中绿色线条为当前指令的短时预测。')).toBeVisible();
});

// SAC与MPPI共用走廊开关，运行中关闭只热更新原任务，宽度输入随之禁用。
test('auto applies corridor toggle to the same running SAC mission',async()=>{
 const {mppiDefaults}=await import('@/navigation/navigation-tuning');
 const fetch=vi.fn().mockResolvedValue({ok:true,json:async()=>({id:'corridor-mission',config_revision:1})});vi.stubGlobal('fetch',fetch);
 const live={...value,snapshot:{...value.snapshot!,planning:{state:'recovering',mission_id:'corridor-mission',config_revision:0,sampling:'sac_mecanum_pretrained',config:{...mppiDefaults},route:[[0,0],[1,0]],command_world:[0,0,0],trajectory:[],sample_trajectories:[]}}} as NavigationResult;
 render(<NavigationRouteControls robot="sentry-1" value={live} route={[]} setRoute={()=>{}} editing={false} setEditing={()=>{}}/>);
 fireEvent.click(screen.getByRole('tab',{name:'SAC'}));
 fireEvent.click(screen.getByRole('switch',{name:'限制路线走廊'}));
 expect(screen.getByRole('spinbutton',{name:'走廊宽度'})).toBeDisabled();
 await waitFor(()=>expect(fetch).toHaveBeenCalledTimes(1),{timeout:1500});
 expect(JSON.parse(fetch.mock.calls[0][1].body)).toMatchObject({expected_mission_id:'corridor-mission',route:[[0,0],[1,0]],config:{corridor_enabled:false,corridor:2}});
});
beforeEach(()=>{const data=new Map<string,string>();Object.defineProperty(window,'localStorage',{configurable:true,value:{getItem:(key:string)=>data.get(key)??null,setItem:(key:string,value:string)=>data.set(key,value),clear:()=>data.clear()}});});
afterEach(()=>{cleanup();window.localStorage.clear();vi.unstubAllGlobals();});
test('velocity PID toggle persists locally and is sent with a new mission',async()=>{
 const fetch=vi.fn().mockResolvedValue({ok:true,json:async()=>({id:'pid-test',config_revision:0})});vi.stubGlobal('fetch',fetch);
 const props={robot:'sentry-1',value,route:[[0,0],[1,0]] as [number,number][],setRoute:()=>{},editing:false,setEditing:()=>{},storageKey:'scene'};
 const view=render(<NavigationRouteControls {...props}/>);fireEvent.click(screen.getByRole('tab',{name:'MPPI'}));
 fireEvent.click(screen.getByRole('switch',{name:'启用速度方向 PID'}));view.unmount();
 render(<NavigationRouteControls {...props}/>);fireEvent.click(screen.getByRole('tab',{name:'MPPI'}));expect(screen.getByRole('switch',{name:'启用速度方向 PID'})).not.toBeChecked();
 fireEvent.click(screen.getByRole('button',{name:'开始导航'}));await waitFor(()=>expect(fetch).toHaveBeenCalled());expect(JSON.parse(fetch.mock.calls[0][1].body).config.velocity_pid_enabled).toBe(false);
});
// 被动显示与绘图不会自动启动任务；任务请求绑定当前机器人和定位会话。
test('submits explicit route planning in current localization session',async()=>{
 const fetch=vi.fn().mockResolvedValue({ok:true,json:async()=>({id:'mission-one'})});vi.stubGlobal('fetch',fetch);
 const editing=vi.fn();render(<NavigationRouteControls robot="sentry-1" value={value} route={[[0,0],[1,0]]} setRoute={()=>{}} editing={false} setEditing={editing}/>);
 expect(fetch).not.toHaveBeenCalled();fireEvent.click(screen.getByText('绘制路线'));expect(editing).toHaveBeenCalledWith(true);expect(fetch).not.toHaveBeenCalled();
 fireEvent.click(screen.getByText('开始导航'));
 await waitFor(()=>expect(fetch).toHaveBeenCalledTimes(1));
 const [path,request]=fetch.mock.calls[0];expect(path).toContain('/robots/sentry-1/navigation/mission');
 expect(JSON.parse(request.body)).toMatchObject({enabled:true,runtime_generation:'runtime-one',source_epoch:7,route:[[0,0],[1,0]]});
 await waitFor(()=>expect(screen.getByRole('button',{name:'停止导航'})).toBeEnabled());
 fireEvent.click(screen.getByRole('button',{name:'停止导航'}));
 await waitFor(()=>expect(fetch).toHaveBeenCalledTimes(2));expect(JSON.parse(fetch.mock.calls[1][1].body).enabled).toBe(false);
});
// 无支撑数据时不能仅凭障碍图的白色背景发起规划。
test('waits for recent localization even when the last scan was tracking',()=>{
 const props={robot:'sentry-1',route:[[0,0],[1,0]] as [number,number][],setRoute:()=>{},editing:false,setEditing:()=>{},response:vi.fn()};
 const scan=(ready:boolean)=>({...value,snapshot:{...value.snapshot!,planner_ready:true,localization_ready:ready}});
 const view=render(<NavigationRouteControls {...props} value={scan(false)}/>);
 expect(screen.getByText('正在等待雷达定位稳定…')).toBeVisible();
 expect(screen.getByRole('button',{name:'开始导航'})).toBeDisabled();
 view.rerender(<NavigationRouteControls {...props} value={scan(true)}/>);
 expect(screen.getByRole('button',{name:'开始导航'})).toBeEnabled();
 expect(props.response).not.toHaveBeenCalled();
});
test('requires support evidence and at least two route points',()=>{
 render(<NavigationRouteControls robot="sentry-1" value={{...value,snapshot:{...value.snapshot!,support_grid:null}}} route={[[0,0],[1,0]]} setRoute={()=>{}} editing={false} setEditing={()=>{}}/>);
 expect(screen.getByText('开始导航')).toBeDisabled();
});

// 来源展示必须依据电控回包，规划完成不等于已经取得控制权。
test('shows native manual override and navigation initialization',()=>{
 const base={...value.snapshot!,planning:{state:'following_route',control_link:{state:'online',transport:'roboctrl_navigation_udp',reason:null,command_enabled:false,control_source:'remote',robot_state:'running'}}};
 const props={robot:'sentry-1',value:{...value,snapshot:base} as NavigationResult,route:[[0,0],[1,0]] as [number,number][],setRoute:()=>{},editing:false,setEditing:()=>{}};
 const view=render(<NavigationRouteControls {...props}/>);expect(screen.getByText('遥控已接管')).toBeVisible();
 view.rerender(<NavigationRouteControls {...props} value={{...value,snapshot:{...base,planning:{...base.planning,control_link:{...base.planning.control_link,control_source:'navigation',robot_state:'initializing'}}}} as NavigationResult}/>);
 expect(screen.getByText('导航接管 · 初始化中')).toBeVisible();expect(screen.queryByText('导航接管 · 执行中')).not.toBeInTheDocument();
});

// 未知观测与优化恢复不能继续显示成“局部受阻”。
test('distinguishes missing observations from optimizer recovery and confirmed blockage',()=>{
 const make=(state:string,reason:string)=>({...value,snapshot:{...value.snapshot!,planning:{state,reason,command_world:[0,0,0],route:[],trajectory:[],sample_trajectories:[]}}}) as NavigationResult;
 const props={robot:'sentry-1',value:make('waiting_for_observation','waiting_for_observed_corridor'),route:[] as [number,number][],setRoute:()=>{},editing:false,setEditing:()=>{}};
 const view=render(<NavigationRouteControls {...props}/>);expect(screen.getByText('等待观测')).toBeVisible();expect(screen.queryByText('已确认局部受阻')).not.toBeInTheDocument();
 view.rerender(<NavigationRouteControls {...props} value={make('recovering','optimizer_no_safe_sample')}/>);expect(screen.getByText('规划恢复中')).toBeVisible();
 view.rerender(<NavigationRouteControls {...props} value={make('blocked','observed_obstacle_limits_progress')}/>);expect(screen.getByText('已确认局部受阻')).toBeVisible();
});

// 偏出走廊与障碍重叠不能再显示为地面点缺失。
test('explains route corridor and footprint collision as distinct constraints',()=>{
 const make=(reason:string)=>({...value,snapshot:{...value.snapshot!,planning:{state:'recovering',reason,command_world:[0,0,0],route:[],trajectory:[],sample_trajectories:[]}}}) as NavigationResult;
 const props={robot:'sentry-1',value:make('outside_route_corridor'),route:[] as [number,number][],setRoute:()=>{},editing:false,setEditing:()=>{}};
 const view=render(<NavigationRouteControls {...props}/>);expect(screen.getByText('当前位置超出路线走廊，请调整路线或走廊宽度')).toBeVisible();
 view.rerender(<NavigationRouteControls {...props} value={make('obstacle_overlaps_current_footprint')}/>);expect(screen.getByText('当前车体足迹与障碍格重叠')).toBeVisible();
});

// 参数编辑不被动启动任务；空输入/越界参数不会发送请求。
test('keeps idle tuning local and validates before starting',async()=>{
 const fetch=vi.fn();vi.stubGlobal('fetch',fetch);
 render(<NavigationRouteControls robot="sentry-1" value={value} route={[[0,0],[1,0]]} setRoute={()=>{}} editing={false} setEditing={()=>{}}/>);
 fireEvent.click(screen.getByRole('tab',{name:'MPPI'}));
 const samples=screen.getByRole('spinbutton',{name:'采样数量'});
 fireEvent.change(samples,{target:{value:'1024'}});fireEvent.blur(samples);
 expect(fetch).not.toHaveBeenCalled();expect(screen.getByText('下次导航使用')).toBeVisible();
 fireEvent.change(samples,{target:{value:'4096'}});fireEvent.blur(samples);
 expect(screen.getByText('64–2048，整数')).toBeVisible();
 fireEvent.click(screen.getByRole('button',{name:'开始导航'}));expect(fetch).not.toHaveBeenCalled();
});

// 运行中自动调参使用当前执行路线与任务版本，不用编辑中的草稿替换任务。
test('auto applies tuning within the existing mission and waits for planner echo',async()=>{
 const fetch=vi.fn().mockResolvedValue({ok:true,json:async()=>({id:'active-mission',config_revision:4})});vi.stubGlobal('fetch',fetch);
 const live={...value,snapshot:{...value.snapshot!,planning:{state:'following_route',mission_id:'active-mission',config_revision:3,route:[[0,0],[2,0]],command_world:[.2,0,0],trajectory:[],sample_trajectories:[]}}} as NavigationResult;
 render(<NavigationRouteControls robot="sentry-1" value={live} route={[[0,0],[7,0]]} setRoute={()=>{}} editing={false} setEditing={()=>{}}/>);
 fireEvent.click(screen.getByRole('tab',{name:'MPPI'}));
 const samples=screen.getByRole('spinbutton',{name:'采样数量'});
 fireEvent.change(samples,{target:{value:'1024'}});fireEvent.blur(samples);
 await waitFor(()=>expect(fetch).toHaveBeenCalledTimes(1));
 expect(JSON.parse(fetch.mock.calls[0][1].body)).toMatchObject({expected_mission_id:'active-mission',expected_config_revision:3,route:[[0,0],[2,0]],config:{samples:1024}});
 expect(await screen.findByText('等待规划器确认')).toBeVisible();
});

// 参数被其他窗口更新时不能把旧草稿显示为已生效；用户可读取当前运行值。
test('conflicting edits retain the draft and can read running configuration',async()=>{
 const {mppiDefaults}=await import('@/navigation/navigation-tuning');
 const fetch=vi.fn().mockResolvedValue({ok:false,json:async()=>({message:'configuration revision conflict'})});vi.stubGlobal('fetch',fetch);
 const make=(revision:number,temperature:number)=>({...value,snapshot:{...value.snapshot!,planning:{state:'following_route',mission_id:'same',config_revision:revision,config:{...mppiDefaults,temperature},route:[[0,0],[2,0]],command_world:[.2,0,0],trajectory:[],sample_trajectories:[]}}}) as NavigationResult;
 const props={robot:'sentry-1',value:make(1,.3),route:[[0,0],[1,0]] as [number,number][],setRoute:()=>{},editing:false,setEditing:()=>{}};
 const view=render(<NavigationRouteControls {...props}/>);
 fireEvent.click(screen.getByRole('tab',{name:'MPPI'}));
 fireEvent.change(screen.getByRole('spinbutton',{name:'温度'}),{target:{value:'.8'}});
 view.rerender(<NavigationRouteControls {...props} value={make(2,.6)}/>);
 fireEvent.blur(screen.getByRole('spinbutton',{name:'温度'}));
 expect(await screen.findByText('应用失败')).toBeVisible();
 expect(JSON.parse(fetch.mock.calls[0][1].body).expected_config_revision).toBe(1);
 expect(screen.getByRole('spinbutton',{name:'温度'})).toHaveValue(.8);
 fireEvent.click(screen.getByRole('button',{name:'读取运行参数'}));
 expect(screen.getByRole('spinbutton',{name:'温度'})).toHaveValue(.6);
});

// 修改参数后无需离开输入框也会自动提交，目标任务身份不改变。
test('debounces tuning without waiting for input blur',async()=>{
 const fetch=vi.fn().mockResolvedValue({ok:true,json:async()=>({id:'same',config_revision:1})});vi.stubGlobal('fetch',fetch);
 const live={...value,snapshot:{...value.snapshot!,planning:{state:'recovering',mission_id:'same',config_revision:0,route:[[0,0],[2,0]],command_world:[0,0,0],trajectory:[],sample_trajectories:[]}}} as NavigationResult;
 render(<NavigationRouteControls robot="sentry-1" value={live} route={[]} setRoute={()=>{}} editing={false} setEditing={()=>{}}/>);
 fireEvent.click(screen.getByRole('tab',{name:'MPPI'}));
 fireEvent.change(screen.getByRole('spinbutton',{name:'足迹半径'}),{target:{value:'.45'}});
 expect(fetch).not.toHaveBeenCalled();
 await waitFor(()=>expect(fetch).toHaveBeenCalledTimes(1),{timeout:1500});
 expect(JSON.parse(fetch.mock.calls[0][1].body)).toMatchObject({expected_mission_id:'same',config:{radius:.45}});
});

// 自动提交后、回显尚未到达时再失焦，不能重复发送相同参数。
test('does not duplicate an accepted tuning update before its echo',async()=>{
 const fetch=vi.fn().mockResolvedValue({ok:true,json:async()=>({id:'same',config_revision:1})});vi.stubGlobal('fetch',fetch);
 const live={...value,snapshot:{...value.snapshot!,planning:{state:'recovering',mission_id:'same',config_revision:0,route:[[0,0],[2,0]],command_world:[0,0,0],trajectory:[],sample_trajectories:[]}}} as NavigationResult;
 render(<NavigationRouteControls robot="sentry-1" value={live} route={[]} setRoute={()=>{}} editing={false} setEditing={()=>{}}/>);
 fireEvent.click(screen.getByRole('tab',{name:'MPPI'}));
 const radius=screen.getByRole('spinbutton',{name:'足迹半径'});
 fireEvent.change(radius,{target:{value:'.45'}});fireEvent.blur(radius);
 await screen.findByText('等待规划器确认');
 fireEvent.blur(radius);
 expect(fetch).toHaveBeenCalledTimes(1);
});

// 显示A*回退原因与路径来源，不能把生成路径等同于已经到达。
test('shows local A-star assistance and its trigger in diagnostics',()=>{
 const live={...value,snapshot:{...value.snapshot!,planning:{state:'following_route',reason:'astar_guided_plan_ready',path_source:'astar',fallback_reason:'optimizer_no_safe_sample',fallback_state:'path_found',route:[[0,0],[1,0]],command_world:[.1,0,0],trajectory:[],sample_trajectories:[]}}} as NavigationResult;
 render(<NavigationRouteControls robot="sentry-1" value={live} route={[]} setRoute={()=>{}} editing={false} setEditing={()=>{}}/>);
 expect(screen.getByText('A* 局部辅助')).toBeVisible();
 expect(screen.queryByText('已到达目标')).not.toBeInTheDocument();
 fireEvent.click(screen.getByRole('tab',{name:'诊断'}));
 expect(screen.getByText('A*已生成局部绕行路径')).toBeVisible();
 expect(screen.getByText('触发原因：本轮未得到安全样本，正在重新优化')).toBeVisible();
});

// SAC 同时显示当前模型路点和最终目标。
test('shows current authored waypoint and final goal for SAC',()=>{
 const live={...value,snapshot:{...value.snapshot!,planning:{state:'following_route',sampling:'sac_mecanum_pretrained',goal:[2,3],local_goal:[0,1],effective_goal:[0,1],controller_goal:[0,1]}}} as NavigationResult;
 render(<NavigationRouteControls robot="sentry-1" value={live} route={[]} setRoute={()=>{}} editing={false} setEditing={()=>{}}/>);
 expect(screen.getByText('前往目标')).toBeVisible();
 expect(screen.getByText('最终目标')).toBeVisible();
 expect(screen.getByText('当前路点')).toBeVisible();
 expect(screen.getByText('0.00, 1.00')).toBeVisible();
 expect(screen.getByText('2.00, 3.00')).toBeVisible();
 expect(screen.queryByText('路线临时点')).not.toBeInTheDocument();
});

// 新模型的空闲推荐只更新运动/足迹，保留用户走廊开关，且不自动开始导航。
test('adopts idle model profile while preserving saved corridor preference',async()=>{
 const {mppiDefaults}=await import('@/navigation/navigation-tuning');
 window.localStorage.setItem('arena.navigation.tuning.navigation:sentry-1',JSON.stringify({...mppiDefaults,corridor_enabled:false,corridor:4,max_speed:.5,radius:.17}));
 const fetch=vi.fn();vi.stubGlobal('fetch',fetch);
 const live={...value,snapshot:{...value.snapshot!,planning:{state:'idle',sampling:'sac_mecanum_pretrained',config:{...mppiDefaults,max_speed:3,acceleration:2,radius:.312,tolerance:.3}}}} as NavigationResult;
 render(<NavigationRouteControls robot="sentry-1" value={live} route={[]} setRoute={()=>{}} editing={false} setEditing={()=>{}}/>);
 fireEvent.click(screen.getByRole('tab',{name:'SAC'}));
 expect(screen.getByRole('spinbutton',{name:'速度上限'})).toHaveValue(3);
 expect(screen.getByRole('spinbutton',{name:'加速度上限'})).toHaveValue(2);
 expect(screen.getByRole('spinbutton',{name:'足迹半径'})).toHaveValue(.312);
 expect(screen.getByRole('switch',{name:'限制路线走廊'})).not.toBeChecked();
 expect(screen.getByRole('spinbutton',{name:'走廊宽度'})).toHaveValue(4);
 expect(fetch).not.toHaveBeenCalled();
});

// 用户已保存的 MPPI 参数应优先于空闲时的推荐配置。
test('preserves saved MPPI settings over an idle database profile',async()=>{
 const {mppiDefaults}=await import('@/navigation/navigation-tuning');
 window.localStorage.setItem('arena.navigation.tuning.navigation:sentry-1',JSON.stringify({...mppiDefaults,max_speed:.8,corridor_enabled:true}));
 const live={...value,snapshot:{...value.snapshot!,planning:{state:'idle',sampling:'mppi_database_profile',config:{...mppiDefaults,max_speed:3,acceleration:3,corridor_enabled:false}}}} as NavigationResult;
 render(<NavigationRouteControls robot="sentry-1" value={live} route={[]} setRoute={()=>{}} editing={false} setEditing={()=>{}}/>);
 fireEvent.click(screen.getByRole('tab',{name:'MPPI'}));
 expect(screen.getByRole('spinbutton',{name:'速度上限'})).toHaveValue(.8);
 expect(screen.getByRole('spinbutton',{name:'走廊宽度'})).toBeEnabled();
 expect(screen.getByText('路线范围为软偏好，允许绕障和偏离后返回。')).toBeVisible();
});

// 修改参数后重新挂载页面，即使旧任务已经结束，也恢复保存值并用于新任务。
test('persists edited tuning across reload and completed missions',async()=>{
 const {mppiDefaults}=await import('@/navigation/navigation-tuning');
 const fetch=vi.fn().mockResolvedValue({ok:true,json:async()=>({id:'new-task'})});vi.stubGlobal('fetch',fetch);
 const props={robot:'sentry-1',value,route:[[0,0],[1,0]] as [number,number][],setRoute:()=>{},editing:false,setEditing:()=>{}};
 const first=render(<NavigationRouteControls {...props}/>);fireEvent.click(screen.getByRole('tab',{name:'MPPI'}));
 const speed=screen.getByRole('spinbutton',{name:'速度上限'});fireEvent.change(speed,{target:{value:'2.4'}});
 expect(JSON.parse(window.localStorage.getItem('arena.navigation.tuning.navigation:sentry-1')!).max_speed).toBe(2.4);
 first.unmount();
 const ended={...value,snapshot:{...value.snapshot!,planning:{state:'reached',mission_id:'old',config_revision:3,config:{...mppiDefaults,max_speed:.8}}}} as NavigationResult;
 render(<NavigationRouteControls {...props} value={ended}/>);fireEvent.click(screen.getByRole('tab',{name:'MPPI'}));
 expect(screen.getByRole('spinbutton',{name:'速度上限'})).toHaveValue(2.4);
 fireEvent.click(screen.getByRole('tab',{name:'路线'}));fireEvent.click(screen.getByText('开始导航'));
 await waitFor(()=>expect(JSON.parse(fetch.mock.calls[0][1].body).config.max_speed).toBe(2.4));
});

// 浏览器保存值和正在运行的任务不同时，保留保存值并明确提示，而不静默改动任务。
test('retains saved tuning when active mission has different settings',async()=>{
 const {mppiDefaults}=await import('@/navigation/navigation-tuning');
 window.localStorage.setItem('arena.navigation.tuning.navigation:sentry-1',JSON.stringify({...mppiDefaults,max_speed:2.4}));
 const live={...value,snapshot:{...value.snapshot!,planning:{state:'following_route',mission_id:'same',config_revision:0,config:{...mppiDefaults,max_speed:.8}}}} as NavigationResult;
 const fetch=vi.fn();vi.stubGlobal('fetch',fetch);
 render(<NavigationRouteControls robot="sentry-1" value={live} route={[]} setRoute={()=>{}} editing={false} setEditing={()=>{}}/>);
 fireEvent.click(screen.getByRole('tab',{name:'MPPI'}));
 expect(screen.getByRole('spinbutton',{name:'速度上限'})).toHaveValue(2.4);
 expect(screen.getByText('运行参数已更新')).toBeVisible();expect(fetch).not.toHaveBeenCalled();
});
