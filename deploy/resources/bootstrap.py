"""Keep the web entrypoint available while Arena's required models are missing."""
import json
import os
import time
from pathlib import Path

root = Path("/arena")
catalog = json.loads((root / "deploy/resources/catalog.json").read_text())
platform = json.loads((root / "deploy/native/platform.json").read_text())
robots = platform["catalog"]["robots"]
required = {"infantry", "world"}
for key in robots:
    if "/heavy:" in key:
        required.add("heavy-legacy" if key.endswith(":1.0.6") else "heavy")
paths = [(root / f["path"].replace("frontend/dist/", "web/", 1), f["size"]) for pack in catalog["packages"]
         if pack["id"] in required for f in pack["files"]]
while not all(path.is_file() and path.stat().st_size == size for path, size in paths):
    time.sleep(1)
os.execv("/arena/arena-runtime", ["arena-runtime", "--config", "/arena/deploy/native/platform.json",
                                 "--state-directory", "/state/runtime"])
