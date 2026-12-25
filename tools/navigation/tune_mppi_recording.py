import os,sys,json,copy,time,dataclasses
os.environ['OPENBLAS_NUM_THREADS']='2'
sys.path.insert(0,'/home/arena/gkd/GKD.RoboNav/tools')
import numpy as np
from scipy.ndimage import distance_transform_edt,label
from route_mppi import Config,Planner,grid_array
import argparse
from pathlib import Path
parser=argparse.ArgumentParser(description='Offline MPPI parameter search on a recorded public navigation snapshot; no robot actuation.')
parser.add_argument('recording',type=Path)
parser.add_argument('--output',type=Path,required=True)
args=parser.parse_args()
import gzip
with (gzip.open(args.recording,'rt') if args.recording.suffix=='.gz' else args.recording.open()) as recording:
 frame=json.load(recording)['snapshot']
g=frame['support_grid'];res=g['resolution'];origin=np.array(g['origin']);h,w=g['height'],g['width'];yy,xx=np.mgrid[:h,:w];centers=origin+(np.stack([xx,yy],-1)+.5)*res
og=frame['denoise']['result']['grid'];a=grid_array(og);ix=np.floor((centers-np.array(og['origin']))/og['resolution']).astype(int);inside=(ix[...,0]>=0)&(ix[...,0]<a.shape[1])&(ix[...,1]>=0)&(ix[...,1]<a.shape[0]);hits=inside&(a[np.clip(ix[...,1],0,a.shape[0]-1),np.clip(ix[...,0],0,a.shape[1]-1)]==100)
clear=distance_transform_edt(np.pad(~hits,1))[1:-1,1:-1]*res-res*2**.5/2
safe=clear>=.34;labels,_=label(safe);rng=np.random.default_rng(923);choices=np.argwhere((clear>.5)&(np.linalg.norm(centers-np.array(frame['position_m'][:2]),axis=-1)<3.))
scenarios=[]
for kind in ['straight','bypass','turn']:
 for attempt in range(5000):
  ai,bi=choices[rng.choice(len(choices),2,replace=False)];start=centers[tuple(ai)];goal=centers[tuple(bi)];dist=np.linalg.norm(goal-start)
  if not 1.6<dist<2.8 or labels[tuple(ai)]!=labels[tuple(bi)]:continue
  line=start+np.linspace(0,1,80)[:,None]*(goal-start);cells=np.floor((line-origin)/res).astype(int);blocked=np.any(clear[cells[:,1],cells[:,0]]<.34)
  if (kind=='bypass')!=blocked:continue
  route=[start.tolist(),goal.tolist()]
  if kind=='turn':
   mid=start+(goal-start)*.5+np.array([-(goal-start)[1],(goal-start)[0]])*.25
   c=np.floor((mid-origin)/res).astype(int)
   if not (0<=c[0]<w and 0<=c[1]<h and clear[c[1],c[0]]>.5):continue
   route=[start.tolist(),mid.tolist(),goal.tolist()]
  scenarios.append({'name':kind,'route':route});break
 else:raise RuntimeError('No scenario '+kind)
print('SCENARIOS',json.dumps(scenarios),flush=True)
def evaluate(cfg,steps=18,seeds=(0,)):
 details=[]
 for seed in seeds:
  for scene in scenarios:
   f=copy.deepcopy(frame);f['position_m'][:2]=scene['route'][0];p=Planner(cfg);p.rng=np.random.default_rng(seed);m={k:f.get(k,0) for k in ['generation','resets','source_epoch']};m.update(id='offline-search',route=scene['route']);vel=np.zeros(2);prev=np.zeros(2);cost=0.;progress=0.;fail=0;min_gap=100.;times=[];ess=[];initial=np.linalg.norm(np.array(scene['route'][-1])-np.array(f['position_m'][:2]));collisions=0
   for step in range(steps):
    r=p.plan(f,m);cmd=np.array(r['command_world'][:2]);pos=np.array(f['position_m'][:2]);delta=cmd-vel;vel+=delta*min(1.,1.*.1/max(np.linalg.norm(delta),1e-12));new=pos+vel*.1;cell=np.floor((new-origin)/res).astype(int);gap=clear[np.clip(cell[1],0,h-1),np.clip(cell[0],0,w-1)]-.34;min_gap=min(min_gap,gap);collisions+=int(gap<0);cost+=.2*np.linalg.norm(cmd-prev)**2+.05*max(0,.2-gap)**2;prev=cmd;f['position_m'][:2]=new.tolist();f['time_ns']+=100_000_000;f['sequence']+=1;f['denoise']['result'].update(time_ns=f['time_ns'],sequence=f['sequence']);times.append(r['compute_ms']);ess.append(r.get('effective_samples',0));fail+=int(r['state'] in ['recovering','waiting_for_observation']);
   distance=np.linalg.norm(np.array(scene['route'][-1])-np.array(f['position_m'][:2]));progress=initial-distance
   # Dimensionless task score: normalized progress, collision/failure, control variation and margin.
   score=8*distance/max(initial,.1)+cost+fail*.12+collisions*100
   details.append({'scenario':scene['name'],'seed':seed,'score':score,'progress_m':progress,'distance_m':distance,'min_gap_m':min_gap,'failures':fail,'collisions':collisions,'mean_ms':float(np.mean(times)),'mean_ess':float(np.mean(ess))})
 return float(np.mean([d['score'] for d in details])),details
candidates=[]
for i in range(12):
 cfg=Config(samples=256,steps=24,dt=.1,radius=.34,margin=.2,corridor=4.,max_speed=.8,acceleration=1.,lookahead=1.5,noise=float(rng.choice([.4,.6,.8])),temperature=float(rng.choice([.15,.3,.6])),goal_weight=float(rng.choice([6,12,24])),running_goal_weight=float(rng.choice([1,2,4])),path_weight=float(rng.choice([3,6,12])),obstacle_weight=float(rng.choice([.2,.5,1.])),terminal_velocity_weight=float(rng.choice([1,2,4])),smoothness_weight=float(rng.choice([.08,.2,.5])),effort_weight=.02)
 score,details=evaluate(cfg);candidates.append({'config':dataclasses.asdict(cfg),'score':score,'details':details});print('SEARCH',i,round(score,4),flush=True)
candidates.sort(key=lambda x:x['score']);final=[]
for i,item in enumerate(candidates[:3]):
 cfg=Config(**{**item['config'],'samples':512,'steps':28});score,details=evaluate(cfg,steps=32,seeds=(7,19));final.append({'config':dataclasses.asdict(cfg),'score':score,'details':details});print('FINAL',i,round(score,4),flush=True)
final.sort(key=lambda x:x['score'])
result={'mode':'offline-recorded-obstacles-simulated-motion-not-Webots-physics','model':'holonomic acceleration-limited response, 0.1s integration','objective':'8*relative remaining distance + command variation + preferred-gap penalty + .12*failed steps + 100*collisions','scenarios':scenarios,'search':candidates,'final':final}
open(args.output,'w').write(json.dumps(result,indent=2));print('WINNER',json.dumps(final[0]),flush=True)

previous=json.load(open(args.output))
best=previous['final'][0]['config'];results=[]
for temp in [.6,1.2,2.4,4.8]:
 cfg=Config(**{**best,'temperature':temp})
 score,details=evaluate(cfg,steps=32,seeds=(7,19))
 results.append({'config':dataclasses.asdict(cfg),'score':score,'details':details})
 print('TEMPERATURE',temp,score,'ESS',[round(d['mean_ess'],1) for d in details],flush=True)
previous['temperature_refinement']=results
open(args.output,'w').write(json.dumps(previous,indent=2))

previous=json.load(open(args.output))
best=previous['final'][0]['config'];results=[]
for corr in [.15,.3,.45]:
 cfg=Config(**{**best,'temperature':1.2,'noise_correlation_s':corr,'goal_weight':12.,'running_goal_weight':2.,'path_weight':6.,'obstacle_weight':.5})
 score,details=evaluate(cfg,steps=32,seeds=(7,19))
 results.append({'config':dataclasses.asdict(cfg),'score':score,'details':details})
 print('CORRELATION',corr,score,'ESS',[round(d['mean_ess'],1) for d in details],flush=True)
previous['correlation_refinement']=results
open(args.output,'w').write(json.dumps(previous,indent=2))
