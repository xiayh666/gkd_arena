"""Pipe-only fixture for the Go contract test. Never opens a listener or device."""
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "tools" / "heavy_terminal"))
from arena_bench.protocol import NAMES, STEP
from arena_bench.terminal import Client, Terminal


def exercise(outcome):
    axes = [
        dict(index=i, name=name, feedback_id=17 + i * 2,
             plan_min_rad=-330 * STEP, plan_max_rad=330 * STEP)
        for i, name in enumerate(NAMES)
    ]
    elapsed_ms = 0
    terminal = Terminal(axes, clock=lambda: elapsed_ms / 1000)
    client = Client()

    def exchange(delay_ms=30):
        nonlocal elapsed_ms
        line = sys.stdin.buffer.readline(2050)
        if not line.endswith(b"\n") or len(line) > 2049:
            raise ValueError("missing or oversized request")
        elapsed_ms += delay_ms
        reply = terminal.handle(client, line[:-1])
        encoded = json.dumps(reply, allow_nan=False, separators=(",", ":")).encode()
        sys.stdout.buffer.write(encoded + b"\n")
        sys.stdout.buffer.flush()
        return reply

    try:
        exchange()       # Inspect, then wait longer than the first ticket lifetime.
        exchange(1000)   # Refresh before the explicit reservation.
        claim = exchange()  # Claim alone must not allow local confirmation.
        assert terminal.reservation() is None
        exchange()       # First neutral frame.
        run = terminal.reservation()
        assert run
        if outcome == "abandoned":
            exchange()   # Release before local confirmation rotates the run.
            assert terminal.reservation() is None
            return

        # Simulate the separate local console entirely in this test process.
        assert terminal.approve(run, claim["confirmation"])
        exchange()       # Neutral while starting.
        sample = (0.02, -0.03, 0.01, 0.0)
        assert terminal.observe(elapsed_ms / 1000, sample, (0,) * 4, True, "恢复中")
        exchange()       # Neutral while recovering.
        assert terminal.observe(elapsed_ms / 1000, sample, (0,) * 4, False, "台架模拟反馈")
        exchange()       # Neutral with fresh feedback.
        assert terminal.read() == b""
        exchange()       # One explicit target, consumed exactly once.
        assert terminal.read() == [v * STEP for v in (4, -3, 2, -1)]
        assert terminal.read() == b""
        exchange()       # Release, before the simulated four-axis readback.
        assert terminal.read() == b" "
        terminal.finished(outcome == "disabled")
        exchange(300)    # Read back disabled or unconfirmed on the same stream.
    finally:
        terminal.close(client)


if __name__ == "__main__":
    exercise(sys.argv[1])
