"""Representative peer using its robot's shared loopback network and workspace."""
from pathlib import Path
import socket
import time

while True:
    with socket.create_connection(("127.0.0.1", 19091), timeout=1) as connection:
        assert connection.recv(1024) == b"fixture-service"
    Path("/work/observer.ready").write_text("connected")
    time.sleep(0.2)
