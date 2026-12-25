import fs from "node:fs/promises";
import * as T from "three";
const file = await fs.readFile("public/assets/robots/infantry.glb");
const jsonLength = file.readUInt32LE(12),
  gltf = JSON.parse(file.subarray(20, 20 + jsonLength).toString());
const bin = file.subarray(28 + jsonLength);
let offset = 0;
const manifest = {},
  chunks = [];
function accessor(id) {
  const a = gltf.accessors[id],
    v = gltf.bufferViews[a.bufferView],
    start = (v.byteOffset || 0) + (a.byteOffset || 0);
  const bytes = bin.subarray(start, start + v.byteLength);
  return a.componentType === 5126
    ? new Float32Array(
        bytes.buffer.slice(
          bytes.byteOffset,
          bytes.byteOffset + bytes.byteLength,
        ),
      )
    : new Uint32Array(
        bytes.buffer.slice(
          bytes.byteOffset,
          bytes.byteOffset + bytes.byteLength,
        ),
      );
}
for (const mesh of gltf.meshes) {
  const p = mesh.primitives[0],
    geometry = new T.BufferGeometry();
  geometry.setAttribute(
    "position",
    new T.BufferAttribute(accessor(p.attributes.POSITION), 3),
  );
  geometry.setIndex(new T.BufferAttribute(accessor(p.indices), 1));
  const edges = new T.EdgesGeometry(geometry, 48),
    array = edges.getAttribute("position").array;
  manifest[mesh.name] = { offset, count: array.length };
  const chunk = Buffer.from(array.buffer, array.byteOffset, array.byteLength);
  chunks.push(chunk);
  offset += chunk.length;
  edges.dispose();
  geometry.dispose();
}
await fs.writeFile(
  "public/assets/robots/infantry-edges.bin",
  Buffer.concat(chunks),
);
await fs.writeFile(
  "public/assets/robots/infantry-edges.json",
  JSON.stringify(manifest),
);
console.log("Precomputed edges", offset, "bytes");
