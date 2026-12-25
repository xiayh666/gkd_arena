#!/usr/bin/env python3
"""Arena robot-local MID360 scans -> RoboNav ROS2 inputs, inside its Docker image.

Requires rclpy, livox_ros_driver2, sensor_msgs and rosgraph_msgs from the image/workspace.
Does not step Webots or command actuators. Reflectivity is unknown (zero).
"""
import argparse
import json
import math
import os
from pathlib import Path
import time
import urllib.error
import urllib.request

MAX_BYTES = 4 * 1024 * 1024


def validate_scan(scan, generation):
    """Validate before publishing any part of a scan, including clock or IMU."""
    def integer(value):
        return isinstance(value, int) and not isinstance(value, bool) and value >= 0

    def vector(value):
        return isinstance(value, list) and len(value) == 3 and all(
            isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) for v in value)

    if scan.get('schema_version') != 1 or scan.get('generation') != generation:
        raise ValueError('scan version or scene generation differs')
    begin, end = scan['begin_ns'], scan['end_ns']
    if not all(integer(v) for v in [begin, end, scan['sequence']]) or not 0 < end - begin <= 120_000_000:
        raise ValueError('invalid scan time or sequence')
    if not isinstance(scan['points'], list) or len(scan['points']) > 20000:
        raise ValueError('point capacity exceeded')
    if not isinstance(scan['imu'], list) or not 1 <= len(scan['imu']) <= 1000:
        raise ValueError('invalid IMU batch')
    previous = 0
    for p in scan['points']:
        offset = p['offset_ns']
        if not integer(offset) or not previous <= offset <= end - begin or not vector(p['xyz_m']):
            raise ValueError('invalid point acquisition time or coordinates')
        previous = offset
    previous = -1
    for imu in scan['imu']:
        stamp = imu['time_ns']
        if not integer(stamp) or not begin <= stamp <= end or stamp <= previous or not vector(imu['gyro_rad_s']) or not vector(imu['acceleration_g']):
            raise ValueError('invalid IMU acquisition time or values')
        previous = stamp
    return scan


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--lidar', help='component identifier; required when more than one is bound')
    parser.add_argument('--lidar-topic', default='/livox/lidar')
    parser.add_argument('--imu-topic', default='/livox/imu')
    parser.add_argument('--ready-file', type=Path)
    args, ros_args = parser.parse_known_args()
    sensors = json.loads(os.environ.get('ARENA_LIDARS', '{}'))
    if args.lidar:
        sensor = sensors[args.lidar]
    elif len(sensors) == 1:
        sensor = next(iter(sensors.values()))
    else:
        parser.error('bind one enabled LiDAR interface, or select --lidar')

    import rclpy
    from rclpy.qos import QoSProfile, ReliabilityPolicy, HistoryPolicy
    from livox_ros_driver2.msg import CustomMsg, CustomPoint
    from sensor_msgs.msg import Imu
    from rosgraph_msgs.msg import Clock

    rclpy.init(args=ros_args)
    node = rclpy.create_node('arena_mid360_bridge')
    lidar_pub = node.create_publisher(CustomMsg, args.lidar_topic, QoSProfile(
        history=HistoryPolicy.KEEP_LAST, depth=5, reliability=ReliabilityPolicy.BEST_EFFORT))
    imu_pub = node.create_publisher(Imu, args.imu_topic, QoSProfile(
        history=HistoryPolicy.KEEP_LAST, depth=1000, reliability=ReliabilityPolicy.BEST_EFFORT))
    clock_pub = node.create_publisher(Clock, '/clock', 10)
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    sequence, last_end, warned_at = None, None, -math.inf

    def stamp(target, ns):
        target.sec, target.nanosec = divmod(ns, 1_000_000_000)

    def poll():
        nonlocal sequence, last_end, warned_at
        try:
            with opener.open(sensor['scan_url'], timeout=.3) as response:
                data = response.read(MAX_BYTES + 1)
            if len(data) > MAX_BYTES:
                raise ValueError('scan response exceeds capacity')
            scan = validate_scan(json.loads(data), sensor['generation'])
            if sequence == scan['sequence']:
                return
            if sequence is not None and (scan['sequence'] < sequence or scan['begin_ns'] < last_end):
                raise ValueError('source simulation time or sequence moved backwards')
            if sequence is not None and (scan['sequence'] != sequence + 1 or scan['begin_ns'] != last_end):
                node.get_logger().warning('LiDAR scans skipped; keeping actual timestamps, no synthetic samples')
            clock = Clock()
            stamp(clock.clock, scan['end_ns'])
            clock_pub.publish(clock)
            for sample in scan['imu']:
                imu = Imu()
                stamp(imu.header.stamp, sample['time_ns'])
                imu.header.frame_id = sensor['imu_frame_id']
                imu.orientation_covariance[0] = -1.
                imu.angular_velocity.x, imu.angular_velocity.y, imu.angular_velocity.z = sample['gyro_rad_s']
                # RoboNav point_lio acceleration_scale=9.81 expects Livox driver's g units.
                imu.linear_acceleration.x, imu.linear_acceleration.y, imu.linear_acceleration.z = sample['acceleration_g']
                imu_pub.publish(imu)
            message = CustomMsg()
            stamp(message.header.stamp, scan['begin_ns'])
            message.header.frame_id = sensor['frame_id']
            message.timebase = scan['begin_ns']
            for sample in scan['points']:
                p = CustomPoint()
                p.x, p.y, p.z = sample['xyz_m']
                p.offset_time = sample['offset_ns']
                p.reflectivity, p.tag, p.line = 0, 0x10, 0
                message.points.append(p)
            message.point_num = len(message.points)
            lidar_pub.publish(message)
            sequence, last_end = scan['sequence'], scan['end_ns']
            if args.ready_file:
                args.ready_file.touch()
        except (OSError, ValueError, KeyError, TypeError) as error:
            now = time.monotonic()
            if now - warned_at >= 5:
                node.get_logger().warning(f'Waiting for valid simulation scan: {error}')
                warned_at = now

    # Timer uses wall clock: the first /clock must not depend on an already running /clock.
    from rclpy.clock import Clock as RosClock, ClockType
    node.create_timer(.02, poll, clock=RosClock(clock_type=ClockType.STEADY_TIME))
    try:
        rclpy.spin(node)
    except KeyboardInterrupt:
        pass
    finally:
        node.destroy_node()
        rclpy.shutdown()


if __name__ == '__main__':
    main()
