#!/usr/bin/env python3
"""Bounded ROS2 integration probe, run in the same isolated robot as RoboNav."""
import argparse
import json
import math
from pathlib import Path
import subprocess
import time
import rclpy
from rclpy.qos import QoSProfile, ReliabilityPolicy
from rosgraph_msgs.msg import Clock
from nav_msgs.msg import Odometry, OccupancyGrid
from sensor_msgs.msg import PointCloud2
from diagnostic_msgs.msg import DiagnosticArray

parser = argparse.ArgumentParser()
parser.add_argument('--terrain', action='store_true')
args = parser.parse_args()
rclpy.init()
node=rclpy.create_node('arena_navigation_probe')
state={'clocks':0,'odometry':0,'diagnostics':[],'invalid_odometry':0,'terrain_clouds':0,'terrain_grids':0}

def clock(m):
    state['clocks']+=1
    state['clock_ns']=m.clock.sec*1000000000+m.clock.nanosec

def odometry(m):
    state['odometry']+=1
    p=m.pose.pose.position
    if not all(math.isfinite(v) for v in [p.x,p.y,p.z]):state['invalid_odometry']+=1
    state['position_m']=[p.x,p.y,p.z]

def diagnostic(m):
    state['diagnostics']=[{'name':s.name,'level':s.level[0] if isinstance(s.level,bytes) else int(s.level),'message':s.message,'values':{v.key:v.value for v in s.values}} for s in m.status]

def terrain_cloud(m):
    if m.width*m.height > 0:
        state['terrain_clouds'] += 1
        state['terrain_voxels'] = m.width*m.height

def terrain_grid(m):
    if m.data and 100 in m.data:
        assert m.header.frame_id == 'odom'
        assert len(m.data) == m.info.width*m.info.height
        assert all(v in (-1, 0, 100) for v in m.data)
        state['terrain_grids'] += 1

def terrain_ready():
    return not args.terrain or (state['terrain_clouds'] > 0 and state['terrain_grids'] > 0 and any(s['name']=='terrain_map/analysis' and s['level']==0 for s in state['diagnostics']))

node.create_subscription(PointCloud2,'/terrain_map/voxels',terrain_cloud,10)
node.create_subscription(OccupancyGrid,'/terrain_map/grid',terrain_grid,10)
node.create_subscription(Clock,'/clock',clock,10)
node.create_subscription(Odometry,'/point_lio/odometry',odometry,10)
node.create_subscription(DiagnosticArray,'/point_lio/diagnostics',diagnostic,10)
# Run the existing unmodified RoboNav CustomMsg/IMU probe concurrently with the ROS executor.
probe=subprocess.Popen(['/usr/bin/python3','/opt/robot/GKD.RoboNav/tools/mid360_probe.py','--seconds','8','--format','custom'],stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
end=time.monotonic()+30
try:
    while time.monotonic()<end:
        rclpy.spin_once(node,timeout_sec=.1)
        if probe.poll() is not None and state['odometry']>5 and state['diagnostics'] and terrain_ready():break
    if probe.poll() is None:probe.terminate()
    stdout,stderr=probe.communicate(timeout=3)
    state['input_probe']=json.loads(stdout) if stdout.strip() else {'error':stderr[-2000:]}
    state['input_probe_exit']=probe.returncode
    state['passed']=terrain_ready() and probe.returncode==0 and state['clocks']>0 and state['odometry']>5 and state['invalid_odometry']==0 and any(s['name']=='point_lio/estimator' and s['level']==0 and s['message']=='tracking' and s['values'].get('invalid_scans')=='0' for s in state['diagnostics'])
    Path('/work/ros2-result.json').write_text(json.dumps(state,indent=2))
    assert state['passed'],state
    Path('/work/ros2-ready').touch()
    while True:rclpy.spin_once(node,timeout_sec=.1)
finally:
    if probe.poll() is None:probe.terminate();probe.wait(timeout=3)
    node.destroy_node();rclpy.shutdown()
