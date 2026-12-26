"""Build a portable browsing catalog without changing Arena installation paths."""
import argparse
import json
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[1]

# Domain knowledge belongs to the publisher. The generic store sees only
# descriptions, labels, groups and references to already published objects.
def definitions(root=ROOT):
    return json.loads((root / "deploy/resources/library.json").read_bytes())


def device_names(root):
    folder = root / "frontend/src/devices"
    dm = folder / "damiao-products.json"
    names = {d["key"]: d["name"] for d in json.loads(dm.read_bytes())} if dm.exists() else {}
    products = folder / "device-products.ts"
    if products.exists():
        names.update(re.findall(r"key:\s*'([^']+)',\s*name:\s*'([^']+)'", products.read_text()))
    return names


PARTS = {
    "chassis": "底盘", "detached_head": "可拆卸头部", "fold": "折叠机构", "yaw": "云台偏航",
    "pitch": "云台俯仰", "pitch_motor": "俯仰电机", "pitch_motor_aux": "辅助俯仰电机",
    "dji_video_transmitter": "图传", "vision_camera": "视觉相机", "armor_front": "前装甲",
    "armor_back": "后装甲", "armor_left": "左装甲", "armor_right": "右装甲",
    "wheel_bl": "左后轮", "wheel_br": "右后轮", "wheel_fl": "左前轮", "wheel_fr": "右前轮",
}
for side, side_name in (("left", "左臂"), ("right", "右臂")):
    for joint, title in (("base_drive", "基座传动"), ("base", "基座"), ("shoulder", "肩部"),
                         ("elbow", "肘部"), ("wrist", "腕部")):
        PARTS[f"arm_{side}_{joint}"] = side_name + title


def heavy_parts(root, version):
    folder = root / "assets/robots/assembly27" / version
    groups = folder / "detachable.json"
    prototype = folder / "model/Heavy.proto"
    if not groups.is_file() or not prototype.is_file():
        return {}
    instances = {str(i): name for name, ids in json.loads(groups.read_bytes())["groups"].items() for i in ids}
    links = re.findall(r'INSTANCE_(\d+)_VISUAL [^\n]*?body-(\d+)-display\.obj', prototype.read_text())
    parts = {}
    for instance, index in links:
        group = instances.get(instance)
        if group in PARTS:
            parts.setdefault(index, set()).add(PARTS[group])
    return {index: "、".join(sorted(names)) for index, names in parts.items()}


def create_library(catalog, root=ROOT):
    config = definitions(root)
    products = device_names(root)
    packages = {p["id"]: {**p, "files": []} for p in catalog["packages"]}
    for key, pack in packages.items():
        # Preserve the version and dependencies from the pinned client catalog.
        for field in ("name", "category", "description", "icon", "tags", "series"):
            if field in config.get(key, {}):
                pack[field] = config[key][field]
    groups = {key: heavy_parts(root, p["version"]) for key, p in packages.items() if p.get("series") == "heavy"}
    scenarios = {}
    projections = {}
    field_display = set()
    for pack in catalog["packages"]:
        for file in pack["files"]:
            if Path(file["path"]).name == "field.stl":
                field_display.add(file["sha256"])

    for pack in catalog["packages"]:
        for file in pack["files"]:
            key = pack["id"]
            src = Path(file["path"])
            ext = src.suffix
            name = src.name
            label = src.stem
            group = ext.lstrip(".").upper() or "其他"
            # Upgrade older catalogs that assigned all simulation meshes to the field.
            if key in ("world", "infantry") and src.parent.name == "meshes" and "infantry" in src.parts and "infantry" in packages:
                key = "infantry"
                part, _, number = src.stem.partition("-indexed-")
                title = PARTS.get(part, part)
                group = "仿真部件" if not number else "外观网格"
                label = title if not number else f"{title} · 网格 {int(number)+1:02d}"
            elif key == "world":
                if name == "field.stl":
                    label, group = "场地外观模型", "外观模型"
                elif name == "field-collision.stl":
                    label, group = "场地碰撞模型", "碰撞模型"
                elif file["sha256"] in field_display:
                    continue
                else:
                    group, label = "场地预览", "场地预览模型"
                    name = "preview-" + file["sha256"][:8] + ext
            elif key == "devices":
                vendor, _, model = src.stem.partition("-")
                group = {"dm": "达妙", "dji": "DJI", "lkm": "瓴控"}.get(vendor, vendor.upper())
                label = f"{group} {products.get(src.stem, model.upper())} 电机"
            elif key in groups:
                if ext == ".glb":
                    group = "整机"
                    label = "Heavy 整机模型"
                    if "teaching" in name:
                        label = "双臂示教模型" if pack["version"] in name else "通用示教模型"
                elif name.startswith("link-"):
                    part = src.stem[5:].removesuffix("-collision")
                    group, label = "碰撞模型", PARTS.get(part, part) + "碰撞体"
                else:
                    match = re.fullmatch(r"body-(\d+)-(display|collision)", src.stem)
                    if match:
                        index, kind = match.groups()
                        part = groups[key].get(index, "零件")
                        role = "外观" if kind == "display" else "碰撞"
                        group = part if part != "零件" else role + "部件"
                        label = f"{part} · {role} {int(index)+1:03d}"
            elif key in {"infantry", "variants"}:
                slug = src.stem.removesuffix("-edges")
                kind = "边线" if ext == ".bin" else "模型"
                if slug == "infantry":
                    group, label = "整机", "Infantry 整机" + kind
                elif slug.startswith("infantry-webots-"):
                    idx = projections.setdefault(slug, len(projections)+1)
                    group, label = "Webots", f"步兵仿真 {idx:02d} · {kind}"
                    name = f"infantry-webots-{idx:02d}" + ext
                elif slug.startswith("imported-"):
                    group, label = "导入模型", "导入机器人" + kind
                    name = "imported-robot" + ext
                else:
                    idx = scenarios.setdefault(slug, len(scenarios)+1)
                    group, label = "装配方案", f"装配方案 {idx:02d} · {kind}"
                    name = f"assembly-{idx:02d}" + ext
            elif key == "obstacles":
                group = "实验数据"
                label = {"cloud": "障碍物点云", "patches": "局部表面数据"}.get(label, label)
            dest = packages[key]["files"]
            dest.append(dict(filename=name, label=label, group=group,
                             size=file["size"], sha256=file["sha256"]))

    def priority(item):
        name = item["filename"]
        kind = 0 if name == "field.stl" or item["group"] == "整机" else (
            1 if name.endswith((".stl", ".glb")) or name.startswith("link-") else 2)
        return kind, item["group"], item["label"]

    for p in packages.values():
        p["files"].sort(key=priority)
    library = {"schema": 1, "packages": [p for p in packages.values() if p["files"]]}

    def objects(data):
        return {(f["sha256"], f["size"]) for p in data["packages"] for f in p["files"]}

    if objects(library) != objects(catalog):
        raise ValueError("Published files must cover exactly the client objects")
    for pack in library["packages"]:
        names = [f["filename"].casefold() for f in pack["files"]]
        if len(set(names)) != len(names):
            raise ValueError(f"Ambiguous file name in {pack['id']}")
    return library


def write_library(manifest, output, root=ROOT):
    target = output / "catalog.json"
    if manifest.resolve() == target.resolve():
        raise ValueError("Choose a different directory for the server catalog")
    library = create_library(json.loads(manifest.read_bytes()), root)
    output.mkdir(parents=True, exist_ok=True)
    temp = target.with_suffix(".tmp")
    temp.write_text(json.dumps(library, ensure_ascii=False, indent=2)+"\n")
    temp.replace(target)
    return target


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("directory", type=Path)
    args = parser.parse_args()
    print(write_library(args.manifest, args.directory))
