#!/usr/bin/env python3
"""One bounded experimental inference, binary stdout; no control or file mutation."""
import argparse
import hashlib
import json
from pathlib import Path
import struct
import sys
import time

AREA=12.6*8.6

def parameters(density,seed):
    if isinstance(density,bool) or not isinstance(density,(int,float)) or not 0<=density<=200:
        raise ValueError('density must be 0..200 points/m2')
    if isinstance(seed,bool) or not isinstance(seed,int) or not 0<=seed<=4294967295:
        raise ValueError('seed must be uint32')
    return round(density*AREA)

def initialize():
    root=Path(__file__).resolve().parents[2]
    workspace=next((p/'GKD.RoboNav' for p in root.parents if (p/'GKD.RoboNav/tools/obstacle_verifier/region_denoise.py').is_file()),None)
    if workspace is None:raise RuntimeError('RoboNav experiment module unavailable')
    sys.path.insert(0,str(workspace/'tools/obstacle_verifier'))
    import numpy as np
    import torch
    from region_denoise import RegionDenoiser,extract,predict,map_scores,metrics
    torch.set_num_threads(2)
    artifacts=root/'doc/obstacle-map/experiment-v2'
    saved=np.load(artifacts/'field-result.npz',allow_pickle=False)
    clean=saved['clean_points'];reference=saved['reference'];origin=saved['origin'];shape=reference.shape
    weights=artifacts/'region-denoiser.pt';checkpoint=torch.load(weights,map_location='cpu',weights_only=True)
    model=RegionDenoiser().eval();model.load_state_dict(checkpoint['state_dict']);threshold=checkpoint['threshold']
    return dict(np=np,model=model,threshold=threshold,clean=clean,reference=reference,origin=origin,shape=shape,weights=weights,extract=extract,predict=predict,map_scores=map_scores,metrics=metrics)

def simulate(context,density,seed):
    count=parameters(density,seed);started=time.perf_counter()
    np=context['np'];model=context['model'];threshold=context['threshold'];clean=context['clean'];reference=context['reference'];origin=context['origin'];shape=context['shape'];weights=context['weights']
    extract=context['extract'];predict=context['predict'];map_scores=context['map_scores'];metrics=context['metrics']
    rng=np.random.default_rng(seed)
    noise=np.column_stack((rng.uniform([-6.3,-4.3],[6.3,4.3],(count,2)),rng.uniform(.06,1.4,count)))
    points=np.concatenate((clean,noise));noise_done=time.perf_counter()
    f,s,records,hit=extract(points,origin,shape);features_done=time.perf_counter()
    prob=predict(model,f,s);network_done=time.perf_counter()
    scores=map_scores(shape,records,prob);result=hit&(scores>=threshold)
    chosen=np.stack([r['ids'] for r in records]);samples=points[chosen]
    point_xy=np.floor((points[:,:2]-origin)/.1).astype(int)
    valid=(point_xy>=0).all(1)&(point_xy<np.array(shape[::-1])).all(1)
    truth=np.zeros(len(points));truth[valid]=reference[point_xy[valid,1],point_xy[valid,0]]
    patches=np.empty((len(records),48,5),dtype='<f4');patches[:,:,:3]=samples;patches[:,:,3]=truth[chosen];patches[:,:,4]=prob[:,None]
    cells=[{k:r[k] for k in ['x','y','evidence_count','central_count']}|{'offset':i*48,'count':48,'plane':None,'keep_score':float(score),'reference_obstacle':bool(reference[r['y'],r['x']])} for i,(r,score) in enumerate(zip(records,prob))]
    cloud=points.astype('<f4');generation={'density':density,'seed':seed,'noise_count':count,'area_m2':AREA,'elapsed_ms':round((time.perf_counter()-started)*1000),'noise_sha256':hashlib.sha256(noise.astype('<f4').tobytes()).hexdigest(),'timings_ms':{'noise':round((noise_done-started)*1000,2),'features':round((features_done-noise_done)*1000,2),'network':round((network_done-features_done)*1000,2),'pack':round((time.perf_counter()-network_done)*1000,2)}}
    meta={'schema_version':2,'task':'region-denoise','source':'可调随机噪点推演 · 原场地离线参考','width':shape[1],'height':shape[0],'resolution':.1,'origin':origin.tolist(),'point_count':len(points),'hits':(hit*100).ravel().tolist(),'geometry':(reference*100).ravel().tolist(),'model':(result*100).ravel().tolist(),'cells':cells,'threshold':threshold,'weights_sha256':hashlib.sha256(weights.read_bytes()).hexdigest(),'generation':generation,'report':{'injected_noise_points':count,'field':metrics(reference,result,hit)}}
    encoded=json.dumps(meta,ensure_ascii=False,separators=(',',':')).encode();padding=b'\0'*((-len(encoded))%4)
    return struct.pack('<4I',0x32444E41,len(encoded),cloud.size,patches.size)+encoded+padding+cloud.tobytes()+patches.tobytes()

def main():
    parser=argparse.ArgumentParser();parser.add_argument('--density',type=float);parser.add_argument('--seed',type=int);parser.add_argument('--serve',action='store_true');args=parser.parse_args()
    if args.serve:
        context=None
        while True:
            line=sys.stdin.buffer.readline(257)
            if not line:return
            if len(line)>256:raise ValueError('request too large')
            request=json.loads(line);parameters(request['density'],request['seed'])
            if context is None:context=initialize()
            payload=simulate(context,request['density'],request['seed'])
            sys.stdout.buffer.write(struct.pack('<I',len(payload)));sys.stdout.buffer.write(payload);sys.stdout.buffer.flush()
    else:
        parameters(args.density,args.seed)
        sys.stdout.buffer.write(simulate(initialize(),args.density,args.seed))

if __name__=='__main__':main()
