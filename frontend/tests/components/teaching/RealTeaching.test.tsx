import {expect,test,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '../../fixtures/render';
import {RealTeaching} from '@/teaching/ArmTeaching';
vi.mock('@/teaching/ArmPoseScene',()=>({default:()=>null}));

test('real controls reflect reported state and send explicit actions',async()=>{
 const calls:unknown[]=[];
 let enabled=false;
 const spy=vi.spyOn(globalThis,'fetch').mockImplementation(async(url,opts)=>{
  if(url==='/state')return Response.json({joints:[0,1,1,0],speed:.1,maxSpeed:2,acceleration:.4,minAcceleration:.1,maxAcceleration:1.2,velocities:[0,-.45,.782,0],calibration:{enabled,ripple:{2:{enabled:false,nm:0},3:{enabled:true,nm:-.05,weight:.75,brake:{enabled:true,std:.023}}},friction:{2:{enabled:false,nm:0},3:{enabled:true,nm:-.15}},damping:{2:{enabled:false,kd:4,last:{speed:.1,kd:4,flatMs:149,std:.0326}},3:{enabled:false,kd:2},4:{enabled:false,kd:.6}},phase:'idle',rows:[]}});
  if(url==='/acceleration')calls.push(JSON.parse(String(opts?.body)));
  if(url==='/control')calls.push(JSON.parse(String(opts?.body)));
  return Response.json({});
 });
 try{
  render(<RealTeaching/>);
  expect(screen.getByRole('dialog',{name:'真车示教执行'})).toBeInTheDocument();
  const toggle=await screen.findByLabelText('LADRC 扰动补偿');
  expect(screen.getByLabelText('运动速度上限')).toHaveAttribute('max','2');
  expect(calls).toEqual([]);
  expect(screen.getByText('-0.450')).toBeInTheDocument();
  expect(screen.getByText('+0.782')).toBeInTheDocument();
  const accel=screen.getByLabelText('加速度上限');
  expect(accel).toHaveAttribute('max','1.2');
  fireEvent.change(accel,{target:{value:'0.8'}});
  await waitFor(()=>expect(calls).toEqual([.8]));
  calls.length=0;
  fireEvent.click(toggle);
  await waitFor(()=>expect(calls).toEqual(['adrc-on']));
  expect(toggle).not.toBeChecked();
  enabled=true;
  await waitFor(()=>expect(toggle).toBeChecked());
  fireEvent.click(screen.getByText('记录往返起点'));
  await waitFor(()=>expect(screen.getByText('立即回位')).toBeEnabled());
  fireEvent.click(screen.getByText('立即回位'));
  await waitFor(()=>expect(calls).toEqual(['adrc-on','arm-return','home']));
  const advanced=screen.getByText(/低速与制动调试 · 肘波动抑制 · 肘摩擦前馈/);
  expect(advanced.closest('details')).not.toHaveAttribute('open');
  fireEvent.click(advanced);
  expect(advanced.closest('details')).toHaveAttribute('open');
  expect(screen.getByText(/σ 0.0326/)).toBeInTheDocument();
  for(const [name,axis] of [['肩','shoulder'],['肘','elbow'],['腕','wrist']]){
   const input=screen.getByLabelText(name+'部低速阻尼试验');
   await waitFor(()=>expect(input).toBeEnabled());
   fireEvent.click(input);
   await waitFor(()=>expect(calls.at(-1)).toBe(axis+'-on'));
  }
  expect(screen.getByText(/肘部 · -0.150 Nm/)).toBeInTheDocument();
  for(const [name,action] of [['肩','friction-shoulder-on'],['肘','friction-elbow-off']]){
   const input=screen.getByLabelText(name+'部摩擦前馈');
   await waitFor(()=>expect(input).toBeEnabled());
   fireEvent.click(input);
   await waitFor(()=>expect(calls.at(-1)).toBe(action));
  }
  expect(screen.getByText(/当前权重 75% · 上次制动（开）速度误差标准差 0.023 rad/)).toBeInTheDocument();
  expect(screen.getByText('编码器最长不变 149 ms')).toBeInTheDocument();
  for(const [name,action] of [['肩','ripple-shoulder-on'],['肘','ripple-elbow-off']]){
   const input=screen.getByLabelText(name+'部低速波动抑制');
   await waitFor(()=>expect(input).toBeEnabled());
   fireEvent.click(input);
   await waitFor(()=>expect(calls.at(-1)).toBe(action));
  }
 }finally{cleanup();spy.mockRestore();}
});
