#!/usr/bin/env python3
"""Install the verified, untransformed static field preview for ordinary.wbt.
Only this reviewed world's single Mesh is supported; not a general WBT converter.
"""
from pathlib import Path
import json
import shutil

ROOT = Path(__file__).resolve().parents[2]
WORLD = ROOT / "assets/simulation/infantry/1.0.2/worlds/ordinary.wbt"
MESH = WORLD.parent / "../assets/field/dd526f5a53200a0a8cb1/field.stl"

def fingerprint(data):
    value = 14695981039346656037
    for byte in data:
        value = ((value ^ byte) * 1099511628211) & ((1 << 64) - 1)
    return f"{value:016x}"

text = WORLD.read_text()
# Fail closed if a different world or transformed field is supplied.
assert text.count("Solid {") == 1 and text.count("Mesh {") == 2
assert "translation" not in text and "rotation" not in text
assert 'url [ "../assets/field/dd526f5a53200a0a8cb1/field.stl" ]' in text
mesh = MESH.read_bytes()
collision_path = MESH.with_name("field-collision.stl")
collision = collision_path.read_bytes()
assert 'boundingObject Mesh { url [ "../assets/field/dd526f5a53200a0a8cb1/field-collision.stl" ] }' in text
identity = fingerprint(WORLD.read_bytes() + mesh + collision)
url = f"/assets/worlds/{identity}.stl"
target = ROOT / "frontend/public" / url.lstrip("/")
target.parent.mkdir(parents=True, exist_ok=True)
shutil.copyfile(MESH, target)
WORLD.with_suffix(".preview.json").write_text(json.dumps({
    "world_text": text, "mesh": str(MESH.relative_to(WORLD.parent)),
    "mesh_fingerprint": fingerprint(mesh), "url": url,
    "collision": {"mesh": str(collision_path.relative_to(WORLD.parent)), "mesh_fingerprint": fingerprint(collision)},
}, indent=2) + "\n")
print(url)
