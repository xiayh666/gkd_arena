import unittest
from obstacle_simulation import parameters
class Parameters(unittest.TestCase):
    # 密度单位必须明确，零噪点及最高允许密度均可复现准确数量。
    def test_counts(self):
        self.assertEqual(parameters(0,0),0);self.assertEqual(parameters(40,9811),4334);self.assertEqual(parameters(200,4294967295),21672)
    # 不能通过非有限数、布尔数或超范围种子扩大推演预算。
    def test_bounds(self):
        for d in [-1,201,float('nan'),float('inf'),True]:
            with self.assertRaises(ValueError):parameters(d,1)
        for seed in [-1,4294967296,1.5,True]:
            with self.assertRaises(ValueError):parameters(40,seed)
if __name__=='__main__':unittest.main()
