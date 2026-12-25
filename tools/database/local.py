#!/usr/bin/env python3
"""Local PostgreSQL launcher. Credentials stay in ignored files and out of argv/output."""
import argparse
import json
import os
from pathlib import Path
import secrets
import socket
import struct
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parents[2]
DIRECTORY = ROOT / ".local/database"
CONTAINER = "arena-postgres"
LABEL = "io.gkd.arena.database"
PORT = "15432"


def host_ready():
    """Test the exact host-side path, not merely a healthy server in a container."""
    try:
        with socket.create_connection(('127.0.0.1', int(PORT)), timeout=.5) as stream:
            stream.settimeout(.5)
            stream.sendall(struct.pack('!II', 8, 80877103))  # PostgreSQL SSLRequest, no credentials.
            return stream.recv(1) in (b'N', b'S')
    except OSError:
        return False


def create(path, image='postgres:16-alpine'):
    # Linux-only local deployment: an exit-node route can steal Docker bridge
    # traffic even when docker-proxy accepts the loopback TCP connection.
    # Explicit loopback binding keeps PostgreSQL off external host interfaces.
    subprocess.run(["docker", "run", "--detach", "--name", CONTAINER, "--label", LABEL + "=true",
                    "--restart", "unless-stopped", "--network", "host", "--env-file", str(path),
                    "--volume", "arena-postgres-data:/var/lib/postgresql/data", image,
                    "postgres", "-p", PORT, "-c", "listen_addresses=127.0.0.1"],
                   check=True, stdout=subprocess.DEVNULL)


def start(path):
    backup = None
    if own_container():
        info = json.loads(subprocess.check_output([
            'docker', 'inspect', '--format',
            '{"network":{{json .HostConfig.NetworkMode}},"image":{{json .Image}},"mounts":{{json .Mounts}}}',
            CONTAINER], text=True))
        if info['network'] == 'host':
            subprocess.run(['docker', 'start', CONTAINER], check=True, stdout=subprocess.DEVNULL)
        else:
            if not any(m.get('Type')=='volume' and m.get('Name')=='arena-postgres-data' and
                       m.get('Destination')=='/var/lib/postgresql/data' for m in info['mounts']):
                raise RuntimeError('数据库挂载不是预期数据卷，未迁移容器')
            backup = CONTAINER + '-bridge-backup-' + str(time.time_ns())
            subprocess.run(['docker', 'stop', CONTAINER], check=True, stdout=subprocess.DEVNULL)
            subprocess.run(['docker', 'rename', CONTAINER, backup], check=True)
            try:
                create(path, info['image'])  # Same pinned image and volume; keep the stopped old container.
            except BaseException:
                restore(backup)
                raise
    else:
        create(path)
    try:
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:
            if host_ready():
                print('Arena PostgreSQL ready at 127.0.0.1:' + PORT)
                if backup:
                    print('已迁移到本机回环连接；数据卷保留，旧容器备份：' + backup)
                return
            time.sleep(.1)
        raise RuntimeError('PostgreSQL宿主机连接未就绪：127.0.0.1:' + PORT)
    except BaseException:
        if backup:
            restore(backup)
        raise


def restore(backup):
    # Never remove a volume. Restore the exact old container if migration fails.
    if own_container():
        subprocess.run(['docker', 'rm', '--force', CONTAINER], check=True, stdout=subprocess.DEVNULL)
    subprocess.run(['docker', 'rename', backup, CONTAINER], check=True)
    subprocess.run(['docker', 'start', CONTAINER], check=True, stdout=subprocess.DEVNULL)

def credentials():
    DIRECTORY.mkdir(mode=0o700, parents=True, exist_ok=True)
    path = DIRECTORY / "postgres.env"
    if not path.exists():
        with open(path, "x", opener=lambda p, flags: os.open(p, flags, 0o600)) as file:
            file.write("POSTGRES_USER=arena\nPOSTGRES_DB=arena\nPOSTGRES_PASSWORD=" + secrets.token_hex(32) + "\n")
    if path.stat().st_mode & 0o077:
        sys.exit("Local credential file must have mode 0600")
    return path, dict(line.split("=", 1) for line in path.read_text().splitlines() if line)

def own_container():
    result = subprocess.run(["docker", "inspect", "--format", '{{ index .Config.Labels "' + LABEL + '" }}', CONTAINER], capture_output=True, text=True)
    if result.returncode:
        return False
    if result.stdout.strip() != "true":
        sys.exit("Container name belongs to another deployment")
    return True

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=["start", "stop", "status", "run"])
    parser.add_argument("args", nargs=argparse.REMAINDER)
    args = parser.parse_args()
    if args.command == "start":
        path, _ = credentials()
        start(path)
    elif args.command == "stop":
        if own_container():
            subprocess.run(["docker", "stop", CONTAINER], check=True, stdout=subprocess.DEVNULL)
        print("Arena PostgreSQL stopped; persistent volume retained")
    elif args.command == "status":
        if not own_container():
            print("Arena PostgreSQL not created")
            return
        subprocess.run(["docker", "inspect", "--format", "{{.State.Status}}", CONTAINER], check=True)
    else:
        _, values = credentials()
        command = args.args
        if command[:1] == ["--"]:
            command = command[1:]
        if not command:
            sys.exit("run requires a command after --")
        # Only our generated alphanumeric credential fields are used; never print the DSN.
        env = dict(os.environ, ARENA_DATABASE_URL=f"host=127.0.0.1 port={PORT} user={values['POSTGRES_USER']} dbname={values['POSTGRES_DB']} password={values['POSTGRES_PASSWORD']}")
        os.chdir(ROOT)
        os.execvpe(command[0], command, env)

if __name__ == "__main__":
    main()
