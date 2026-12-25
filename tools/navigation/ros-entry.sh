#!/usr/bin/env bash
# Use ROS and the existing built workspace from the program's Docker image/rootfs.
set -e
workspace=${ARENA_ROBONAV_WORKSPACE:-/opt/robot/GKD.RoboNav}
source /opt/ros/jazzy/setup.bash
source "$workspace/install/setup.bash"
# Colcon Rust-generated hooks may embed the original Docker build path.
# Relocate only public dependency search paths; leave the mounted workspace unchanged.
for variable in AMENT_PREFIX_PATH CMAKE_PREFIX_PATH COLCON_PREFIX_PATH LD_LIBRARY_PATH PYTHONPATH; do
    value=${!variable:-}
    export "$variable=${value//\/workspace\/GKD.RoboNav/$workspace}"
done
exec "$@"
