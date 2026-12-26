"""Verify summary counts without sending expected fixture failures to Actions."""
from io import StringIO
import unittest

from run import SuiteResult


class ReportingTests(unittest.TestCase):
    def test_multiple_subtest_failures_do_not_hide_a_passed_method(self):
        class Sample(unittest.TestCase):
            def check_even(self, values):
                for value in values:
                    with self.subTest(value=value):
                        self.assertEqual(value % 2, 0)

            def test_passing_variants(self):
                self.check_even((2, 4))

            def test_failing_variants(self):
                self.check_even((1, 3))

        suite = unittest.TestLoader().loadTestsFromTestCase(Sample)
        result = unittest.TextTestRunner(stream=StringIO(), resultclass=SuiteResult).run(suite)
        self.assertFalse(result.wasSuccessful())
        self.assertEqual(result.testsRun, 2)
        self.assertEqual(result.passed, 1)
        self.assertEqual(len(result.failures), 2)
