"""Run the compiled service with a tiny disposable, non-Arena catalog."""
from hashlib import sha256
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[2]


def main(port):
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        binary = Path(os.environ.get("RESOURCE_STORE_BIN", root / "server")).resolve()
        if "RESOURCE_STORE_BIN" not in os.environ:
            subprocess.run(["go", "build", "-o", binary, "."], cwd=ROOT, check=True)
        (root / "objects").mkdir()

        def file(filename, label, group="附件", data=b"example"):
            key = sha256(data).hexdigest()
            (root / "objects" / key).write_bytes(data)
            return dict(filename=filename, label=label, group=group, sha256=key, size=len(data))

        model = file("sample.obj", "示教夹具", "夹具", b"v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n")
        shapes = [file(f"{i}.bin", f"部件 {i}") for i in range(31)]
        packs = [
            dict(id="tool", name="夹具套件", series="tool", version="2", category="自定义工具",
                 tags=["演示", "工装"], requires=["base"], files=[model, *shapes]),
            dict(id="older", name="夹具套件", series="tool", version="1", category="自定义工具",
                 tags=["演示"], requires=[], files=[model]),
            dict(id="base", name="通用零件", category="配件", version="1", requires=[],
                 files=[file("part.txt", "型号 9103")]),
        ]
        (root / "catalog.json").write_text(json.dumps(dict(schema=1, packages=packs)))
        with subprocess.Popen([binary, "serve", "-listen", f"127.0.0.1:{port}", "-data", root]) as child:
            signal.signal(signal.SIGTERM, lambda *_: child.terminate())
            sys.exit(child.wait())


if __name__ == "__main__":
    main(int(sys.argv[1]))
