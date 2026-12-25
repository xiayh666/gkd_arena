// External labeling inspired by Bekos et al. (2007), Cmolik/Bittner (2010),
// and Bobak et al. (2020). Application solver, not a reproduction of their algorithms.
export interface Point {
  x: number;
  y: number;
}
export interface Rect {
  left: number;
  right: number;
  top: number;
  bottom: number;
}
export interface LabelSite {
  id: string;
  anchor: Point;
  width: number;
  height: number;
  priority?: number;
}
export interface LabelPlacement extends Rect {
  id: string;
  side: "left" | "right";
  anchor: Point;
  port: Point;
  points: Point[];
}
export interface LabelFrame {
  width: number;
  height: number;
  model: Rect;
  top?: number;
  bottom?: number;
}
const epsilon = 1e-6;
function cross(a: Point, b: Point, c: Point) {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}
function onSegment(a: Point, b: Point, p: Point) {
  return (
    Math.abs(cross(a, b, p)) < epsilon &&
    p.x >= Math.min(a.x, b.x) - epsilon &&
    p.x <= Math.max(a.x, b.x) + epsilon &&
    p.y >= Math.min(a.y, b.y) - epsilon &&
    p.y <= Math.max(a.y, b.y) + epsilon
  );
}
export function segmentsIntersect(a: Point, b: Point, c: Point, d: Point) {
  const x1 = cross(a, b, c),
    x2 = cross(a, b, d),
    x3 = cross(c, d, a),
    x4 = cross(c, d, b);
  return (
    (((x1 > epsilon && x2 < -epsilon) || (x1 < -epsilon && x2 > epsilon)) &&
      ((x3 > epsilon && x4 < -epsilon) || (x3 < -epsilon && x4 > epsilon))) ||
    onSegment(a, b, c) ||
    onSegment(a, b, d) ||
    onSegment(c, d, a) ||
    onSegment(c, d, b)
  );
}
export function leadersIntersect(a: LabelPlacement, b: LabelPlacement) {
  for (let i = 1; i < a.points.length; i++)
    for (let j = 1; j < b.points.length; j++)
      if (
        segmentsIntersect(
          a.points[i - 1],
          a.points[i],
          b.points[j - 1],
          b.points[j],
        )
      )
        return true;
  return false;
}
export function rectanglesOverlap(a: Rect, b: Rect) {
  return (
    a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top
  );
}
function leaderHitsRect(label: LabelPlacement, rect: Rect) {
  const corners = [
    { x: rect.left, y: rect.top },
    { x: rect.right, y: rect.top },
    { x: rect.right, y: rect.bottom },
    { x: rect.left, y: rect.bottom },
  ];
  for (let i = 1; i < label.points.length; i++)
    for (let j = 0; j < 4; j++)
      if (
        segmentsIntersect(
          label.points[i - 1],
          label.points[i],
          corners[j],
          corners[(j + 1) % 4],
        )
      )
        return true;
  return false;
}
// Weighted isotonic regression minimizes movement while imposing exact label separation.
function pack(
  sites: LabelSite[],
  side: "left" | "right",
  frame: LabelFrame,
  previous: Map<string, LabelPlacement>,
): LabelPlacement[] | null {
  if (!sites.length) return [];
  sites.sort((a, b) => a.anchor.y - b.anchor.y || a.id.localeCompare(b.id));
  const gap = 12,
    margin = 16,
    top = frame.top ?? 32,
    bottom = frame.bottom ?? frame.height - 32;
  const offsets = [0];
  for (let i = 1; i < sites.length; i++)
    offsets.push(
      offsets[i - 1] + (sites[i - 1].height + sites[i].height) / 2 + gap,
    );
  const low = top + sites[0].height / 2,
    high = bottom - sites.at(-1)!.height / 2 - offsets.at(-1)!;
  if (high < low) return null;
  const blocks: { start: number; end: number; sum: number; weight: number }[] =
    [];
  sites.forEach((s, i) => {
    const old = previous.get(s.id),
      weight = old?.side === side ? 3 : 0;
    const target =
      (s.anchor.y + weight * (old ? (old.top + old.bottom) / 2 : 0)) /
      (1 + weight);
    blocks.push({
      start: i,
      end: i,
      sum: (target - offsets[i]) * (1 + weight),
      weight: 1 + weight,
    });
    while (blocks.length > 1) {
      const a = blocks.at(-2)!,
        b = blocks.at(-1)!;
      if (a.sum / a.weight <= b.sum / b.weight) break;
      blocks.splice(-2, 2, {
        start: a.start,
        end: b.end,
        sum: a.sum + b.sum,
        weight: a.weight + b.weight,
      });
    }
  });
  const ys: number[] = [];
  for (const b of blocks)
    for (let i = b.start; i <= b.end; i++)
      ys[i] = Math.max(low, Math.min(high, b.sum / b.weight)) + offsets[i];
  const portX =
    side === "left" ? frame.model.left - 24 : frame.model.right + 24;
  const result: LabelPlacement[] = [];
  for (let i = 0; i < sites.length; i++) {
    const site = sites[i],
      y = ys[i],
      left = side === "left" ? portX - site.width : portX,
      right = left + site.width;
    if (left < margin || right > frame.width - margin) return null;
    const port = { x: portX, y },
      elbow = { x: portX + (side === "left" ? 16 : -16), y };
    result.push({
      id: site.id,
      side,
      anchor: site.anchor,
      port,
      points: [site.anchor, elbow, port],
      left,
      right,
      top: y - site.height / 2,
      bottom: y + site.height / 2,
    });
  }
  return result;
}
function valid(labels: LabelPlacement[]) {
  for (let i = 0; i < labels.length; i++)
    for (let j = i + 1; j < labels.length; j++)
      if (
        rectanglesOverlap(labels[i], labels[j]) ||
        leadersIntersect(labels[i], labels[j]) ||
        leaderHitsRect(labels[i], labels[j]) ||
        leaderHitsRect(labels[j], labels[i])
      )
        return false;
  return true;
}
export function layoutLabels(
  input: LabelSite[],
  frame: LabelFrame,
  previous = new Map<string, LabelPlacement>(),
): LabelPlacement[] {
  // If space is insufficient, keep selected/important labels instead of breaking constraints.
  const sites = input
    .filter(
      (s) =>
        Number.isFinite(s.anchor.x) &&
        Number.isFinite(s.anchor.y) &&
        s.width > 0 &&
        s.height > 0,
    )
    .sort(
      (a, b) =>
        (b.priority || 0) - (a.priority || 0) ||
        Number(previous.has(b.id)) - Number(previous.has(a.id)) ||
        a.id.localeCompare(b.id),
    )
    .slice(0, 12);
  while (sites.length) {
    let best: LabelPlacement[] | null = null,
      bestCost = Infinity;
    for (let mask = 0; mask < 2 ** sites.length; mask++) {
      const left: LabelSite[] = [],
        right: LabelSite[] = [];
      sites.forEach((site, i) => (mask & (1 << i) ? left : right).push(site));
      const a = pack(left, "left", frame, previous),
        b = pack(right, "right", frame, previous);
      if (!a || !b) continue;
      const labels = [...a, ...b];
      if (!valid(labels)) continue;
      let cost = 0;
      for (const label of labels) {
        for (let i = 1; i < label.points.length; i++)
          cost += Math.hypot(
            label.points[i].x - label.points[i - 1].x,
            label.points[i].y - label.points[i - 1].y,
          );
        const old = previous.get(label.id);
        if (old) {
          cost += 2 * Math.hypot(label.left - old.left, label.top - old.top);
          if (old.side !== label.side) cost += 180;
        }
      }
      if (cost < bestCost) {
        best = labels;
        bestCost = cost;
      }
    }
    if (best) return best;
    sites.pop();
  }
  return [];
}

// Circular contour candidates with explicit conflict rejection and temporal cost.
export function layoutCircularLabels(
  input: LabelSite[],
  frame: LabelFrame,
  previous = new Map<string, LabelPlacement>(),
): LabelPlacement[] {
  const center = {
    x: (frame.model.left + frame.model.right) / 2,
    y: (frame.model.top + frame.model.bottom) / 2,
  };
  const radius =
    Math.hypot(
      frame.model.right - frame.model.left,
      frame.model.bottom - frame.model.top,
    ) /
      2 +
    24;
  const top = frame.top ?? 16,
    bottom = frame.bottom ?? frame.height - 16;
  const sites = [...input].sort(
    (a, b) =>
      (b.priority || 0) - (a.priority || 0) ||
      Number(previous.has(b.id)) - Number(previous.has(a.id)) ||
      a.id.localeCompare(b.id),
  );
  const placed: LabelPlacement[] = [];
  for (const site of sites) {
    let best: LabelPlacement | null = null,
      cost = Infinity;
    const preferred = Math.atan2(
      site.anchor.y - center.y,
      site.anchor.x - center.x,
    );
    for (let step = 0; step < 72; step++) {
      const angle = preferred + (step * Math.PI * 2) / 72,
        c = Math.cos(angle),
        s = Math.sin(angle),
        side = c < 0 ? "left" : "right";
      const port = { x: center.x + radius * c, y: center.y + radius * s };
      const left = side === "left" ? port.x - site.width : port.x,
        right = left + site.width;
      const candidate: LabelPlacement = {
        id: site.id,
        side,
        anchor: site.anchor,
        port,
        left,
        right,
        top: port.y - site.height / 2,
        bottom: port.y + site.height / 2,
        points: [
          site.anchor,
          { x: port.x + (side === "left" ? 16 : -16), y: port.y },
          port,
        ],
      };
      if (
        left < 16 ||
        right > frame.width - 16 ||
        candidate.top < top ||
        candidate.bottom > bottom ||
        rectanglesOverlap(candidate, frame.model)
      )
        continue;
      if (
        placed.some(
          (p) =>
            rectanglesOverlap(
              {
                ...candidate,
                left: left - 6,
                right: right + 6,
                top: candidate.top - 6,
                bottom: candidate.bottom + 6,
              },
              p,
            ) ||
            leadersIntersect(candidate, p) ||
            leaderHitsRect(candidate, p) ||
            leaderHitsRect(p, candidate),
        )
      )
        continue;
      const old = previous.get(site.id);
      let score = Math.hypot(port.x - site.anchor.x, port.y - site.anchor.y);
      if (old)
        score +=
          2 * Math.hypot(candidate.left - old.left, candidate.top - old.top);
      if (score < cost) {
        cost = score;
        best = candidate;
      }
    }
    if (best) placed.push(best);
  }
  return placed;
}
