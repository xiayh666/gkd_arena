"""Build peer-only covers and low-detail device meshes from the published models."""
import argparse
import hashlib
import json
from pathlib import Path
import struct
import subprocess
import tempfile

from PIL import Image, ImageOps

ROOT = Path(__file__).resolve().parents[2]
FRONTEND = ROOT / "frontend"
CATALOG = ROOT / "deploy/resources/catalog.json"
DEVICE_PATH = "frontend/dist/assets/devices/"
LIMIT = 512 * 1024


def triangles(data: bytes) -> int:
    magic, version, size, length, kind = struct.unpack_from("<4sIII4s", data)
    if (magic, version, size, kind) != (b"glTF", 2, len(data), b"JSON"):
        raise ValueError("Expected a GLB 2.0 model")
    doc = json.loads(data[20:20+length])
    if any("uri" in item for key in ("buffers", "images") for item in doc.get(key, [])):
        raise ValueError("Device previews must be self-contained")
    return sum(
        doc["accessors"][primitive["indices"]]["count"] // 3
        for mesh in doc["meshes"] for primitive in mesh["primitives"]
    )


def devices(dest: Path, models: Path, gltfpack: Path) -> None:
    # Keep these independent from the installable files. Geometry is simplified
    # with material boundaries intact. Quantization needs no WASM on the site.
    entries = [item for pack in json.loads(CATALOG.read_text())["packages"]
               for item in pack["files"] if item["path"].startswith(DEVICE_PATH)
               and item["path"].endswith(".glb")]
    if not entries:
        raise ValueError("No device models in the resource catalog")
    with tempfile.TemporaryDirectory(dir=dest) as folder:
        for item in entries:
            source = models / Path(item["path"]).name
            data = source.read_bytes()
            if hashlib.sha256(data).hexdigest() != item["sha256"]:
                raise ValueError(f"Catalog mismatch for {source.name}")
            out = Path(folder) / source.name
            ratio = min(12_000 / triangles(data), 0.4)
            subprocess.run([str(gltfpack), "-i", str(source), "-o", str(out),
                            "-si", f"{ratio:.5f}", "-sp", "-se", "0.006",
                            "-vp", "13", "-vn", "8"], check=True)
            if out.stat().st_size > LIMIT or triangles(out.read_bytes()) == 0:
                raise ValueError(f"Invalid preview size for {source.name}")
        for out in Path(folder).glob("*.glb"):
            out.replace(dest / out.name)
    print(f"{len(entries)} device previews")


def build(dest: Path, models: Path, gltfpack: Path, devices_only: bool) -> None:
    dest.mkdir(parents=True, exist_ok=True)
    devices(dest, models, gltfpack)
    if devices_only:
        return
    sources = [
        FRONTEND / "public/assets/robots/infantry.webp",
        *(FRONTEND / "src/downloads/thumbnails").glob("*.webp"),
    ]
    for source in sorted(sources):
        with Image.open(source) as image:
            poster = ImageOps.exif_transpose(image)
            poster.thumbnail((448, 448), Image.Resampling.LANCZOS)
            poster.save(dest / (source.stem + ".webp"), "WEBP", quality=79, method=6)
    print(f"{len(sources)} posters, {sum(p.stat().st_size for p in dest.glob('*.webp'))} bytes")


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("destination", type=Path)
    cli.add_argument("--gltfpack", type=Path, default=Path("gltfpack"))
    cli.add_argument("--models", type=Path, default=FRONTEND / "public/assets/devices")
    cli.add_argument("--devices-only", action="store_true")
    args = cli.parse_args()
    build(args.destination, args.models, args.gltfpack, args.devices_only)
