"""Local package installer. Only paths and checksums in the shipped catalog are trusted."""
import hashlib
import json
import os
import re
import threading
from urllib.parse import urlsplit
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.request import Request, urlopen

CATALOG = Path(__file__).with_name("catalog.json")


class Installer:
    def __init__(self, root, source, catalog, dev=False):
        self.source = source.rstrip("/")
        if self.source and (urlsplit(self.source).scheme not in {"http","https"} or not urlsplit(self.source).hostname):
            raise ValueError("ARENA_RESOURCE_URL must be an HTTP(S) base URL")
        self.root = root.resolve()
        self.dev = dev
        platform = self.root / "deploy/native/platform.json"
        robots = json.loads(platform.read_text())["catalog"]["robots"] if platform.exists() else {}
        self.required = ["world", "infantry"] + list(dict.fromkeys(
            "heavy-legacy" if k.endswith(":1.0.6") else "heavy" for k in robots if "/heavy:" in k))
        self.lock = threading.RLock()
        self.cache = {}
        self.queue = []
        self.active = None
        self.errors = {}
        self.packs = {p["id"]: p for p in catalog["packages"]}
        if catalog["schema"] != 1 or len(self.packs) != len(catalog["packages"]):
            raise ValueError("Invalid resource catalog")
        self.previews = {}
        for pack in self.packs.values():
            for item in pack["files"]:
                self.path(item)
                if not re.fullmatch("[0-9a-f]{64}", item["sha256"]) or item["size"] < 0:
                    raise ValueError("Invalid resource metadata")
                if item["path"].startswith("frontend/dist/"):
                    self.previews[item["sha256"]] = item
        self.resolve(list(self.packs))

    def path(self, item):
        rel = Path(item["path"])
        if (not rel.parts[:1] == ("assets",) and rel.parts[:2] != ("frontend", "dist")) or (
                ".." in rel.parts or rel.suffix not in {".bin", ".glb", ".obj", ".stl"}):
            raise ValueError("Invalid asset path")
        if self.dev and rel.parts[0] == "frontend":
            rel = Path("frontend/public", *rel.parts[2:])
        path = self.root / rel
        if path.resolve() != path:
            raise ValueError("拒绝写入符号链接")
        return path

    def resolve(self, keys):
        result = []
        visiting = set()

        def visit(key):
            if key in result:
                return
            if key in visiting or key not in self.packs:
                raise ValueError("资源包依赖无效")
            visiting.add(key)
            for dep in self.packs[key]["requires"]:
                visit(dep)
            visiting.remove(key)
            result.append(key)
        for key in keys:
            visit(key)
        return result

    def valid(self, path, item):
        try:
            stat = path.stat()
        except FileNotFoundError:
            return False
        if stat.st_size != item["size"]:
            return False
        key = (stat.st_ino, stat.st_mtime_ns, stat.st_ctime_ns)
        if self.cache.get(path, (None,))[0] != key:
            with path.open("rb") as f:
                self.cache[path] = key, hashlib.file_digest(f, "sha256").hexdigest()
        return self.cache[path][1] == item["sha256"]

    def partial(self, path):
        temp = path.with_name(path.name + ".arena-part")
        if temp.is_symlink() or (temp.exists() and temp.stat().st_nlink != 1):
            raise ValueError("临时文件路径无效")
        return temp

    def fetch(self, item):
        path = self.path(item)
        if self.valid(path, item):
            return
        path.parent.mkdir(parents=True, exist_ok=True)
        temp = self.partial(path)
        offset = temp.stat().st_size if temp.exists() else 0
        size = item["size"]
        if offset > size:
            temp.unlink()
            offset = 0
        if size == 0:
            temp.touch()
        if offset < size:
            request = Request(f"{self.source}/objects/{item['sha256']}",
                              headers={"Range": f"bytes={offset}-"} if offset else {})
            with urlopen(request, timeout=25) as response:
                if response.status == 200:
                    offset = 0
                elif response.status != 206 or response.headers.get("Content-Range") != f"bytes {offset}-{size-1}/{size}":
                    raise ValueError("服务器返回的下载范围不匹配")
                with temp.open("ab" if offset else "wb") as f:
                    while data := response.read(256 * 1024):
                        offset += len(data)
                        if offset > size:
                            raise ValueError("资源超出清单大小")
                        f.write(data)
            if offset < size:
                raise ValueError("下载中断，可继续下载")
        if not self.valid(temp, item):
            temp.unlink()
            raise ValueError("文件校验失败，请重试")
        # Keep any older or locally edited copy outside the catalog.
        if path.exists():
            with path.open("rb") as f:
                previous = hashlib.file_digest(f, "sha256").hexdigest()
            backup = path.with_name(path.name + ".arena-backup-" + previous)
            if not backup.exists():
                os.link(path, backup)
        temp.replace(path)

    def submit(self, keys):
        with self.lock:
            if not self.source:
                raise ValueError("未配置资源服务器 ARENA_RESOURCE_URL")
            for key in self.resolve(keys):
                if key != self.active and key not in self.queue:
                    self.queue.append(key)
                    self.errors.pop(key, None)
            if self.active is None and self.queue:
                self.active = self.queue.pop(0)
                threading.Thread(target=self.run, daemon=True).start()

    def run(self):
        while self.active:
            key = self.active
            try:
                pack = self.packs[key]
                if any(k in self.errors for k in pack["requires"]):
                    raise ValueError("依赖下载失败，请重试")
                for item in pack["files"]:
                    self.fetch(item)
            except Exception as error:
                self.errors[key] = str(error)
            with self.lock:
                self.active = self.queue.pop(0) if self.queue else None
                if self.active is None:
                    return

    def status(self):
        rows = []
        for key, pack in self.packs.items():
            total = done = 0
            verified = True
            for item in pack["files"]:
                total += item["size"]
                path = self.path(item)
                if self.valid(path, item):
                    done += item["size"]
                else:
                    verified = False
                    try:
                        done += min(self.partial(path).stat().st_size, max(0, item["size"] - 1))
                    except FileNotFoundError:
                        pass
            state = ("downloading" if key == self.active else "queued" if key in self.queue else
                     "failed" if key in self.errors else "installed" if verified else "missing")
            rows.append({**{k: v for k,v in pack.items() if k != "files"},
                         "total": total, "done": done, "state": state, "error": self.errors.get(key)})
        for row in rows:
            if row["state"] == "installed" and any(
                    r["state"] != "installed" for r in rows if r["id"] in row["requires"]):
                row["state"] = "incomplete"
        return dict(configured=bool(self.source), packages=rows, required=self.required)


class Handler(BaseHTTPRequestHandler):
    def reply(self, code, value):
        data = json.dumps(value).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def preview(self, digest):
        # The browser can request only a known preview object, never a host path
        # or a Webots mesh. This read does not enqueue a host installation.
        item = installer.previews.get(digest)
        if item is None:
            return self.send_error(404)
        try:
            path = installer.path(item)
            if installer.valid(path, item):
                stream = path.open("rb")
            elif installer.source:
                stream = urlopen(f"{installer.source}/objects/{digest}", timeout=25)
                if stream.status != 200 or stream.headers.get("Content-Length") != str(item["size"]):
                    stream.close()
                    return self.send_error(502)
            else:
                return self.send_error(404)
        except (OSError, ValueError):
            return self.send_error(502)
        with stream:
            self.send_response(200)
            self.send_header("Content-Type", "application/octet-stream")
            self.send_header("Cache-Control", "private, no-store")
            self.send_header("Content-Length", str(item["size"]))
            self.end_headers()
            try:
                remaining = item["size"]
                while remaining:
                    data = stream.read(min(256 * 1024, remaining))
                    if not data:
                        break
                    remaining -= len(data)
                    self.wfile.write(data)
            except OSError:
                self.close_connection = True

    def do_GET(self):
        match = re.fullmatch(r"/api/v1/resources/objects/([0-9a-f]{64})", self.path)
        if match:
            return self.preview(match[1])
        if self.path != "/api/v1/resources":
            return self.send_error(404)
        try:
            self.reply(200, installer.status())
        except (OSError, ValueError) as e:
            self.reply(500, {"error": str(e)})

    def do_POST(self):
        if self.path != "/api/v1/resources" or self.headers.get("X-Arena-Action") != "install":
            return self.send_error(403)
        try:
            size = int(self.headers.get("Content-Length", 0))
            if not 0 < size <= 4096:
                raise ValueError("请求大小无效")
            keys = json.loads(self.rfile.read(size))
            if not isinstance(keys, list) or not keys or not all(isinstance(k, str) for k in keys):
                raise ValueError("资源包列表无效")
            installer.submit(keys)
            self.reply(202, {"queued": True})
        except ValueError as e:
            self.reply(400, {"error": str(e)})


if __name__ == "__main__":
    installer = Installer(Path(__file__).resolve().parents[2], os.getenv("ARENA_RESOURCE_URL", ""),
                          json.loads(CATALOG.read_text()), os.getenv("ARENA_RESOURCE_DEV") == "1")
    ThreadingHTTPServer(("127.0.0.1", 17901), Handler).serve_forever()
