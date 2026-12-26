import { expect, test } from "vitest";
import {
  layoutLabels,
  layoutCircularLabels,
  leadersIntersect,
  rectanglesOverlap,
  type LabelSite,
} from "@/models/label-layout";
import { visibleAnchors } from "@/models/visible-anchors";
const frame = {
  width: 1100,
  height: 800,
  model: { left: 290, right: 810, top: 150, bottom: 650 },
  top: 80,
  bottom: 680,
};
const sites: LabelSite[] = Array.from({ length: 7 }, (_, i) => ({
  id: "m" + i,
  anchor: { x: 360 + (i % 3) * 150, y: 310 + i * 13 },
  width: 180,
  height: 32,
}));
// 密集锚点必须满足标签互斥、模型外放置和连线不相交，不能只靠截图判断。
test("dense external labels satisfy hard geometry constraints", () => {
  const labels = layoutLabels(sites, frame);
  expect(labels.length).toBe(7);
  for (const label of labels) {
    expect(label.top).toBeGreaterThanOrEqual(frame.top);
    expect(label.bottom).toBeLessThanOrEqual(frame.bottom);
    expect(rectanglesOverlap(label, frame.model)).toBe(false);
  }
  for (let i = 0; i < labels.length; i++)
    for (let j = i + 1; j < labels.length; j++) {
      expect(rectanglesOverlap(labels[i], labels[j])).toBe(false);
      expect(leadersIntersect(labels[i], labels[j])).toBe(false);
    }
});
// 轻微移动保留左右归属和较近的位置，避免每帧重新分栏导致跳动。
test("small motion retains stable placements", () => {
  const before = layoutLabels(sites, frame),
    old = new Map(before.map((l) => [l.id, l]));
  const after = layoutLabels(
    sites.map((s) => ({
      ...s,
      anchor: { x: s.anchor.x + 1, y: s.anchor.y + 1 },
    })),
    frame,
    old,
  );
  expect(after.length).toBe(before.length);
  for (const label of after) {
    expect(label.side).toBe(old.get(label.id)!.side);
    expect(Math.abs(label.top - old.get(label.id)!.top)).toBeLessThan(5);
  }
});
// 空间不足时优先保留选中模块，不能把标签挤进模型或移出画布。
test("crowding keeps priority and never emits an infeasible layout", () => {
  const labels = layoutLabels(
    sites.map((s, i) => ({ ...s, priority: i === 6 ? 100 : 0 })),
    { ...frame, top: 100, bottom: 140 },
  );
  expect(labels.some((l) => l.id === "m6")).toBe(true);
  expect(labels.length).toBeLessThan(sites.length);
});
// ID缓冲中的可见表面才有锚点；未出现在缓冲中的背面模块不得被标成可见。
test("anchors are selected from visible ID regions", () => {
  const pixels = new Uint8Array(16 * 16 * 4);
  for (let y = 4; y < 12; y++)
    for (let x = 4; x < 12; x++) pixels[(y * 16 + x) * 4] = 1;
  const result = visibleAnchors(
    pixels,
    16,
    16,
    ["visible", "hidden"],
    160,
    160,
    new Map(),
  );
  expect(result.regions.map((r) => r.node)).toEqual(["visible"]);
  expect(result.regions[0].anchor.x).toBeGreaterThan(40);
  expect(result.regions[0].anchor.x).toBeLessThan(120);
});

// 圆周候选必须保持标签在模型外，端口到中心等距，并拒绝相交的引线。
test("circular contour keeps ports on the enclosing circle", () => {
  const labels = layoutCircularLabels(sites, {
    ...frame,
    width: 1400,
    height: 1000,
    model: { left: 520, right: 880, top: 300, bottom: 600 },
    bottom: 900,
  });
  expect(labels.length).toBeGreaterThan(2);
  const radius = Math.hypot(360, 300) / 2 + 24;
  for (const label of labels) {
    expect(Math.hypot(label.port.x - 700, label.port.y - 450)).toBeCloseTo(
      radius,
    );
    expect(
      rectanglesOverlap(label, {
        left: 520,
        right: 880,
        top: 300,
        bottom: 600,
      }),
    ).toBe(false);
  }
  for (let i = 0; i < labels.length; i++)
    for (let j = i + 1; j < labels.length; j++)
      expect(leadersIntersect(labels[i], labels[j])).toBe(false);
});
