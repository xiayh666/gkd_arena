#!/usr/bin/env python3
"""Example vision-program input: consume this robot's declared simulated cameras."""
import argparse
import json
import os
from pathlib import Path
import time
import urllib.request
import cv2
import numpy as np

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--camera',help='camera identifier from ARENA_CAMERAS; defaults to the first')
    parser.add_argument('--frames',type=int,default=10)
    parser.add_argument('--output',type=Path,help='optional last JPEG output')
    args=parser.parse_args()
    cameras=json.loads(os.environ.get('ARENA_CAMERAS','{}'))
    if not cameras:parser.error('no cameras declared for this program; bind its camera TCP interface first')
    if args.frames<1:parser.error('--frames must be positive')
    name=args.camera or next(iter(cameras))
    if name not in cameras:parser.error('unknown camera identifier')
    endpoint=cameras[name]['frame_url']
    sequence=None
    for _ in range(args.frames):
        end=time.monotonic()+5
        while True:
            try:
                with urllib.request.urlopen(endpoint,timeout=1) as response:
                    data=response.read();current=int(response.headers['X-Arena-Sequence']);simulation=float(response.headers['X-Arena-Simulation-Time'])
                image=cv2.imdecode(np.frombuffer(data,dtype=np.uint8),cv2.IMREAD_COLOR)
                if image is None:raise ValueError('invalid JPEG')
                if current!=sequence:break
            except OSError:
                pass
            if time.monotonic()>=end:raise TimeoutError('no new camera frame within 5 seconds')
            time.sleep(.02)
        sequence=current
        print(json.dumps({'camera':name,'sequence':sequence,'simulation_time_s':simulation,'width':image.shape[1],'height':image.shape[0]}),flush=True)
        if args.output:args.output.write_bytes(data)
if __name__=='__main__':main()
