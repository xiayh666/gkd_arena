#!/usr/bin/env python3
"""Compatibility entry: sentry validation now uses native RoboNav, without ROS."""
from pathlib import Path
import runpy
runpy.run_path(str(Path(__file__).with_name('native_navigation.py')), run_name='__main__')
