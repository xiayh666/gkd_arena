#!/usr/bin/env python3
"""Run the opt-in PostgreSQL integration test using a disposable, localhost-only DB."""
import json
import socket
from pathlib import Path
import subprocess
import time
import uuid

ROOT = Path(__file__).resolve().parents[2]
def sql_text(path):
    lines=[]
    for line in path.read_text().splitlines():
        if line.startswith("\\ir "):
            lines.append(sql_text((path.parent / line[4:]).resolve()))
        else:
            lines.append(line)
    return "\n".join(lines)+"\n"
name = "arena-pg-test-" + uuid.uuid4().hex[:10]

def run(*args, **kwargs):
    return subprocess.run(args, check=True, text=True, **kwargs)

try:
    with socket.socket() as port_socket:
        port_socket.bind(("127.0.0.1", 0))
        fixture_port = port_socket.getsockname()[1]
    run("docker", "run", "--detach", "--name", name,
        "-p", f"127.0.0.1:{fixture_port}:5432", "-e", "POSTGRES_HOST_AUTH_METHOD=trust",
        "postgres:16-alpine", stdout=subprocess.DEVNULL)
    for _ in range(100):
        if subprocess.run(["docker", "exec", name, "pg_isready", "-h", "127.0.0.1", "-U", "postgres"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0:
            break
        time.sleep(0.1)
    else:
        raise RuntimeError("fixture PostgreSQL did not become ready")
    port = run("docker", "port", name, "5432/tcp", capture_output=True).stdout.strip().split(":")[-1]
    import os
    env = dict(os.environ, ARENA_TEST_DATABASE_URL=f"host=127.0.0.1 port={port} user=postgres dbname=postgres")
    run("cargo", "test", "--offline", "-p", "arena-runtime", "--test", "postgres_device_models", "--", "--ignored", "--nocapture", cwd=ROOT, env=env)
    run("docker", "exec", name, "createdb", "-U", "postgres", "authoring_verification")
    authoring_env = dict(env, ARENA_TEST_DATABASE_URL=env["ARENA_TEST_DATABASE_URL"].replace("dbname=postgres", "dbname=authoring_verification"))
    run("cargo", "test", "--offline", "-p", "arena-runtime", "--test", "postgres_authoring", "authoring_relations_are_the_source_of_truth", "--", "--ignored", "--exact", "--nocapture", cwd=ROOT, env=authoring_env)
    run("docker", "exec", name, "createdb", "-U", "postgres", "directory_verification")
    directory_env=dict(env,ARENA_TEST_DATABASE_URL=env["ARENA_TEST_DATABASE_URL"].replace("dbname=postgres","dbname=directory_verification"))
    run("cargo", "test", "--offline", "-p", "arena-runtime", "--test", "postgres_authoring", "database_directory_owns_project_and_versions", "--", "--ignored", "--exact", "--nocapture", cwd=ROOT, env=directory_env)
    # Baseline SQL constraint suite still passes after application migration/typed-column changes.
    run("docker", "exec", name, "createdb", "-U", "postgres", "ddl_verification")
    for filename in ("schema.sql", "verify.sql"):
        result = run("docker", "exec", "-i", name, "psql", "-U", "postgres", "-d", "ddl_verification", "-v", "ON_ERROR_STOP=1", input=sql_text(ROOT / "doc/database-design" / filename), capture_output=True)
        if filename == "verify.sql":
            print(result.stdout.splitlines()[-1])
    # Exercise a real database outage and reconnect against an isolated runtime, not the live service.
    import socket
    import tempfile
    import urllib.request
    import urllib.error
    with tempfile.TemporaryDirectory(prefix="arena-pg-outage-") as directory:
        directory = Path(directory)
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            api_port = listener.getsockname()[1]
        (directory / "Fixture.proto").write_text("# configuration test fixture")
        (directory / "platform.json").write_text(json.dumps({"config_version": 1, "manager_bind": f"127.0.0.1:{api_port}", "scene": "scene.json"}))
        (directory / "scene.json").write_text(json.dumps({"config_version": 1, "id": "db-test", "robots": [{"id": "test", "definition": "robot.json"}]}))
        (directory / "robot.json").write_text(json.dumps({"config_version": 1, "id": "test", "model": {"prototype": "Fixture.proto"}, "programs": [{"id": "observe", "command": ["/bin/true"]}]}))
        runtime_env = dict(os.environ, ARENA_DATABASE_URL=env["ARENA_TEST_DATABASE_URL"])
        binary = ROOT / "target/debug/arena-runtime"
        def request(path):
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{api_port}/api/v1/{path}", timeout=6) as response:
                    return response.status, json.load(response)
            except urllib.error.HTTPError as error:
                return error.code, json.load(error)
        with (directory / "runtime.log").open("wb") as log:
            process = subprocess.Popen([str(binary), "--config", str(directory / "platform.json"), "--state-directory", str(directory / "state")], cwd=ROOT, env=runtime_env, stdout=log, stderr=log)
        try:
            for _ in range(100):
                if process.poll() is not None:
                    raise RuntimeError("isolated runtime startup failed")
                try:
                    status, before = request("device-models")
                    if status == 200:
                        break
                except OSError:
                    pass
                time.sleep(0.1)
            else:
                raise RuntimeError("isolated runtime unavailable")
            run("docker", "stop", "--time", "2", name, stdout=subprocess.DEVNULL)
            for path in ("device-models", "catalog", "directory", "project"):
                status, body = request(path)
                assert status == 503 and body["code"] == "database_unavailable", (path, status)
            run("docker", "start", name, stdout=subprocess.DEVNULL)
            for _ in range(100):
                status, after = request("device-models")
                if status == 200:
                    break
                time.sleep(0.1)
            else:
                raise RuntimeError("runtime did not reconnect")
            assert before == after, "database restart changed model document"
            assert not list((directory / "state").rglob("device-models.json")), "unexpected JSON fallback"
        finally:
            process.terminate()
            try:
                process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()
        # Explicit DB selection must fail startup if the database is unreachable.
        failed_env = dict(runtime_env, ARENA_DATABASE_URL="host=127.0.0.1 port=1 user=postgres dbname=postgres")
        failed = subprocess.run([str(binary), "--config", str(directory / "platform.json"), "--state-directory", str(directory / "state")], cwd=ROOT, env=failed_env, capture_output=True, timeout=10)
        assert failed.returncode != 0, "database outage silently enabled file storage"
        required = json.loads((directory / "platform.json").read_text())
        required["require_database"] = True
        (directory / "platform.json").write_text(json.dumps(required))
        without_database = dict(os.environ)
        without_database.pop("ARENA_DATABASE_URL", None)
        missing = subprocess.run([str(binary), "--config", str(directory / "platform.json")], cwd=ROOT, env=without_database, capture_output=True, timeout=10)
        assert missing.returncode != 0 and b"PostgreSQL is required" in missing.stderr, "migrated project silently reopened file storage"

    print(json.dumps({"postgres_http_integration": "passed", "relational_authoring_http_and_load": "passed", "database_directory_without_legacy_manifests": "passed", "schema_constraints": "passed", "outage_recovery_and_startup_failure": "passed", "fixture": "disposable localhost-only container", "production_data_used": False}))
finally:
    subprocess.run(["docker", "rm", "-f", "-v", name], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
