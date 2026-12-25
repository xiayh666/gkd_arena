import type { Point, Rect } from "./label-layout";
export interface VisibleRegion {
  node: string;
  anchor: Point;
  pixels: number;
}
// ID-buffer regions, not bounding-box centers: anchors stay on visible geometry.
export function visibleAnchors(
  pixels: Uint8Array,
  width: number,
  height: number,
  names: string[],
  screenWidth: number,
  screenHeight: number,
  previous: Map<string, Point>,
): { regions: VisibleRegion[]; bounds: Rect | null } {
  const ids = new Uint16Array(width * height),
    distance = new Float32Array(width * height);
  let minX = width,
    maxX = 0,
    minY = height,
    maxY = 0;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const source = ((height - 1 - y) * width + x) * 4,
        index = y * width + x,
        id = pixels[source] + (pixels[source + 1] << 8);
      ids[index] = id;
      if (id) {
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
        distance[index] = 1e4;
      }
    }
  if (minX === width) return { regions: [], bounds: null };
  // Two-pass chamfer distance to the region boundary, favoring an unambiguous interior pixel.
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = y * width + x,
        id = ids[i];
      if (!id) continue;
      const left = x && ids[i - 1] === id ? distance[i - 1] + 1 : 1,
        up = y && ids[i - width] === id ? distance[i - width] + 1 : 1;
      distance[i] = Math.min(distance[i], left, up);
    }
  for (let y = height - 1; y >= 0; y--)
    for (let x = width - 1; x >= 0; x--) {
      const i = y * width + x,
        id = ids[i];
      if (!id) continue;
      const right =
          x < width - 1 && ids[i + 1] === id ? distance[i + 1] + 1 : 1,
        down =
          y < height - 1 && ids[i + width] === id ? distance[i + width] + 1 : 1;
      distance[i] = Math.min(distance[i], right, down);
    }
  const best = new Map<
    number,
    { score: number; x: number; y: number; pixels: number }
  >();
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = y * width + x,
        id = ids[i];
      if (!id || !names[id - 1]) continue;
      const old = previous.get(names[id - 1]),
        px = ((x + 0.5) / width) * screenWidth,
        py = ((y + 0.5) / height) * screenHeight;
      const score =
        distance[i] -
        (old?.x === undefined ? 0 : 0.018 * Math.hypot(px - old.x, py - old.y));
      const entry = best.get(id);
      if (!entry) best.set(id, { score, x: px, y: py, pixels: 1 });
      else {
        entry.pixels++;
        if (score > entry.score) {
          entry.score = score;
          entry.x = px;
          entry.y = py;
        }
      }
    }
  return {
    regions: [...best]
      .filter(([, v]) => v.pixels >= 6)
      .map(([id, v]) => ({
        node: names[id - 1],
        anchor: { x: v.x, y: v.y },
        pixels: v.pixels,
      })),
    bounds: {
      left: (minX / width) * screenWidth,
      right: ((maxX + 1) / width) * screenWidth,
      top: (minY / height) * screenHeight,
      bottom: ((maxY + 1) / height) * screenHeight,
    },
  };
}
