"""No ROS installation required for scan trust-boundary tests."""
import copy
import unittest
from mid360_bridge import validate_scan

class ScanValidation(unittest.TestCase):
    def setUp(self):
        self.scan={'schema_version':1,'generation':[1]*16,'sequence':1,'begin_ns':0,'end_ns':100000000,'points':[{'xyz_m':[1,0,0],'offset_ns':20000000}],'imu':[{'time_ns':10000000,'gyro_rad_s':[0,0,0],'acceleration_g':[0,0,1]}]}

    # Corrupt point or IMU timing must be rejected before any /clock or ROS message is published.
    def test_wrong_generation_nonfinite_or_time(self):
        self.assertEqual(validate_scan(self.scan,[1]*16),self.scan)
        with self.assertRaises(ValueError):validate_scan(self.scan,[2]*16)
        for field,value in [('offset_ns',100000001),('offset_ns',False),('xyz_m',[1,float('nan'),0])]:
            scan=copy.deepcopy(self.scan);scan['points'][0][field]=value
            with self.assertRaises(ValueError):validate_scan(scan,[1]*16)
        scan=copy.deepcopy(self.scan);scan['imu']*=2
        with self.assertRaises(ValueError):validate_scan(scan,[1]*16)

if __name__=='__main__':unittest.main()
