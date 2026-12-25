"""Representative long-running program, not a motor controller."""
from pathlib import Path
import socket

listener = socket.socket()
listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
listener.bind(("127.0.0.1", 19091))
listener.listen()
Path("/work/server.ready").write_text("ready")
while True:
    connection, _ = listener.accept()
    with connection:
        connection.sendall(b"fixture-service")
