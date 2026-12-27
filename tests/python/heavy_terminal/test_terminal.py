"""No device, subprocess, listener or real clock is involved in these tests."""
from io import BytesIO
import json
import math
import unittest

from arena_bench.local import serve_peer
from arena_bench.protocol import NAMES, NEUTRAL, STEP, joint_limits, parse, target
from arena_bench.terminal import Client, Terminal


def axes():
    return [dict(name=name, index=i, feedback_id=17+2*i,
                 plan_min_rad=-100*STEP, plan_max_rad=100*STEP)
            for i, name in enumerate(NAMES)]


POSE = [11, -22, 0, 0, 33, 2, 2, 0, -44, 0, 0, 0, 12]


class ProtocolTests(unittest.TestCase):
    def test_device_order_feedback_and_lattice_are_mandatory(self):
        for key, value in (("index", 5), ("name", NAMES[0]), ("feedback_id", 18),
                           ("plan_min_rad", 1.5*STEP), ("plan_min_rad", -4),
                           ("plan_max_rad", -100*STEP), ("plan_max_rad", math.nan)):
            with self.subTest(field=key, value=value):
                config = axes()
                config[1][key] = value
                with self.assertRaises(ValueError):
                    joint_limits(config)

    def test_only_left_pose_or_exact_neutral(self):
        limits = joint_limits(axes())
        self.assertIsNone(target(NEUTRAL, limits))
        self.assertEqual(target(POSE, limits), [i*STEP for i in [11, -22, 33, -44]])
        for i, v in [(0, True), (1, 0.1), (2, 1), (3, 1), (4, 101), (5, 1),
                     (6, 3), (7, 660), (8, -101), (9, 1), (10, 1), (11, 1), (12, 13)]:
            with self.subTest(channel=i):
                wrong = POSE.copy()
                wrong[i] = v
                with self.assertRaises(ValueError):
                    target(wrong, limits)

    def test_reject_ambiguous_envelopes(self):
        for line in (b'{"id":1,"id":2,"type":"bench","request":{"action":"state"}}',
                     b'{"id":true,"type":"bench","request":{"action":"state"}}',
                     b'{"id":1,"type":"bench","request":{"action":"approve"}}',
                     b'{"id":1,"type":"bench","request":{"action":"send","sequence":1}}',
                     b'{"id":1,"type":"bench","request":{"action":"claim"},"ticket":"abc"}',
                     b'{"id":1,"type":"bench","request":{"action":"state","args":[]}}',
                     b'{"id":1,"type":"bench","request":{"action":"state"}}{}',
                     b' ' * 2049):
            with self.assertRaises(ValueError):
                parse(line)

    def test_memory_transport_can_only_observe_on_first_read(self):
        output = BytesIO()
        serve_peer(Terminal(axes()), BytesIO(
            b'{"id":1,"type":"bench","request":{"action":"state"}}\n'
            b'{"id":2,"type":"bench","request":{"action":"state"}}'), output)
        reply = json.loads(output.getvalue())
        self.assertEqual(reply["snapshot"]["phase"], "waiting")
        self.assertIsNone(reply["snapshot"]["joints"])
        self.assertNotIn("lease", reply)
        self.assertLess(len(output.getvalue()), 4096)


class ReceiverTests(unittest.TestCase):
    def setUp(self):
        self.now = 10.
        self.receiver = Terminal(axes(), clock=lambda: self.now)
        self.peer = Client()

    def request(self, action="state", *, peer=None, ticket=None, **args):
        sender = peer or self.peer
        data = dict(type="bench", id=sender.last_id+1, request=dict(action=action, **args))
        if action in ("claim", "send"):
            data["ticket"] = ticket or sender.ticket
        return self.receiver.handle(sender, json.dumps(data).encode())

    def pulse(self, values=NEUTRAL, **kwargs):
        self.sequence += 1
        return self.request("send", values=values, sequence=self.sequence, lease=self.lease, **kwargs)

    def reserve(self):
        self.sequence = 0
        self.run = self.request()["snapshot"]["run"]
        response = self.request("claim")
        self.assertEqual(response["snapshot"]["phase"], "reserved")
        self.lease = response["lease"]
        self.code = response["confirmation"]
        self.assertRegex(self.code, r"^[a-f0-9]{6}$")
        self.assertIsNone(self.receiver.reservation())
        self.assertFalse(self.receiver.approve(self.run, self.code))
        self.assertEqual(self.pulse()["snapshot"]["phase"], "reserved")
        self.assertEqual(self.receiver.reservation(), self.run)

    def start(self):
        self.reserve()
        self.assertFalse(self.receiver.approve(self.run, ""))
        self.assertTrue(self.receiver.approve(self.run, self.code.upper()))
        self.assertEqual(self.pulse()["snapshot"]["phase"], "starting")
        self.receiver.check()

    def observe(self, recovering=False):
        self.assertTrue(self.receiver.observe(self.now, [0.]*4, [0.]*4, recovering, "feedback"))

    def test_no_remote_start_and_only_one_owner(self):
        self.reserve()
        other = Client()
        observed = self.request(peer=other)
        self.assertNotIn("lease", observed)
        self.assertNotIn("confirmation", observed)
        self.assertNotIn("confirmation", self.pulse())
        self.assertEqual(self.request("claim", peer=other)["state"], "busy")
        self.assertEqual(self.request("release", peer=other, lease=self.lease)["state"], "expired")
        with self.assertRaises(RuntimeError):
            self.receiver.check()
        self.assertEqual(self.pulse(POSE)["state"], "rejected")
        self.assertIsNone(self.receiver.reservation())

    def test_cancel_before_approval_rotates_run(self):
        self.reserve()
        other = Client()
        self.request(peer=other)
        snapshot = self.request("release", lease=self.lease)["snapshot"]
        self.assertEqual(snapshot["phase"], "waiting")
        self.assertNotEqual(snapshot["run"], self.run)
        self.assertEqual(self.request("claim", peer=other)["state"], "expired")
        self.assertFalse(self.receiver.approve(self.run, self.code))
        self.assertIsNone(snapshot["ageMs"])

    def test_old_confirmation_cannot_start_another_reservation(self):
        self.reserve()
        run, code = self.run, self.code
        self.request("release", lease=self.lease)
        self.reserve()
        self.assertFalse(self.receiver.approve(run, code))
        self.assertFalse(self.receiver.approve(self.run, self.code + "0"))
        self.assertTrue(self.receiver.approve(self.run, self.code))
        self.assertFalse(self.receiver.approve(self.run, self.code))

    def test_expired_ticket_cannot_claim_or_revive(self):
        self.request()
        self.now += .100
        self.assertEqual(self.request("claim")["state"], "expired")
        self.reserve()
        old = self.peer.ticket
        self.assertEqual(self.pulse()["state"], "ok")
        self.assertEqual(self.pulse(ticket=old)["state"], "expired")
        self.assertFalse(self.receiver.approve(self.run, self.code))

    def test_only_one_pose_consumed(self):
        self.start()
        self.observe()
        self.assertEqual(self.pulse(POSE)["state"], "ok")
        self.assertEqual(self.pulse()["state"], "ok")
        self.assertEqual(self.receiver.read(), [i*STEP for i in [11, -22, 33, -44]])
        self.assertEqual(self.receiver.read(), b"")
        self.receiver.close(self.peer)
        self.assertEqual(self.receiver.read(), b" ")
        with self.assertRaises(RuntimeError):
            self.receiver.check()

    def test_no_blind_motion_during_start_or_recovery(self):
        self.start()
        self.assertEqual(self.pulse(POSE)["state"], "rejected")
        self.assertEqual(self.receiver.read(), b" ")
        self.assertFalse(self.receiver.observe(self.now, [0]*4, [0]*4, False, ""))

    def test_recovery_discards_pending_pose(self):
        self.start()
        self.observe()
        self.pulse(POSE)
        self.now += .01
        self.observe(True)
        self.assertEqual(self.receiver.read(), b"")
        self.assertEqual(self.pulse(POSE)["state"], "rejected")
        self.assertEqual(self.receiver.read(), b" ")

    def test_stalled_frame_stops_without_another_request(self):
        self.start()
        self.observe()
        self.pulse(POSE)
        self.now += .100
        with self.assertRaises(RuntimeError):
            self.receiver.check()
        self.assertEqual(self.receiver.read(), b" ")
        self.assertIsNone(self.request()["snapshot"]["joints"])

    def test_expired_pending_pose_is_never_delivered_on_a_new_pulse(self):
        self.start()
        self.observe()
        self.now += .060
        self.pulse(POSE)
        self.now += .050
        self.pulse()
        self.assertEqual(self.receiver.read(), b" ")

    def test_neutral_does_not_make_feedback_fresh(self):
        self.start()
        self.observe()
        for _ in range(3):
            self.now += .06
            self.assertEqual(self.pulse()["state"], "ok")
        self.now += .03
        response = self.pulse()
        self.assertEqual(response["state"], "expired")
        self.assertNotIn("ticket", response)
        self.assertIsNone(self.request()["snapshot"]["velocities"])

    def test_repeated_sample_is_not_new_feedback(self):
        self.start()
        self.observe()
        self.assertFalse(self.receiver.observe(self.now, [0.]*4, [0.]*4, False, ""))
        self.assertEqual(self.receiver.read(), b" ")

    def test_duplicate_sequence_with_fresh_ticket_revokes(self):
        self.start()
        self.observe()
        self.assertEqual(self.pulse(POSE)["state"], "ok")
        self.sequence -= 1
        self.assertEqual(self.pulse()["state"], "rejected")
        self.assertEqual(self.receiver.read(), b" ")

    def test_release_is_distinct_from_verified_disabled(self):
        self.start()
        self.observe()
        stopped = self.request("release", lease=self.lease)
        self.assertEqual(stopped["snapshot"]["phase"], "stopping")
        self.assertNotIn("ticket", stopped)
        self.assertEqual(self.receiver.read(), b" ")
        self.receiver.finished(True)
        self.receiver.finished(False)
        self.assertEqual(self.request()["snapshot"]["phase"], "disabled")
        self.assertEqual(self.request("claim")["state"], "busy")

    def test_local_stop_failure_never_reports_disabled(self):
        self.start()
        self.receiver.stopping()
        self.receiver.finished(False)
        self.assertEqual(self.request()["snapshot"]["phase"], "unconfirmed")

    def test_warmup_never_exposes_a_motion_window(self):
        self.start()
        self.assertTrue(self.receiver.observe(self.now, [0]*4, [0]*4, False, "", warmed_up=False))
        self.assertEqual(self.receiver.read(), b"")
        snapshot = self.pulse()["snapshot"]
        self.assertEqual(snapshot["phase"], "starting")
        self.assertIsNone(snapshot["joints"])
        self.assertEqual(self.pulse(POSE)["state"], "rejected")

    def test_owner_cannot_replace_a_ticket_by_querying(self):
        self.start()
        self.assertEqual(self.request()["state"], "rejected")
        self.assertEqual(self.receiver.read(), b" ")

    def test_startup_has_a_hard_deadline_even_with_pulses(self):
        self.start()
        for _ in range(81):
            self.now += .061
            self.assertEqual(self.pulse()["state"], "ok")
        self.now += .061
        self.assertEqual(self.pulse()["state"], "expired")
        with self.assertRaises(RuntimeError):
            self.receiver.check()
