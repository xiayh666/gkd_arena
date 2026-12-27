import { chromium, expect } from "@playwright/test";
import assert from "node:assert/strict";
const workspace = await (await fetch("http://127.0.0.1:17901/api/v1/project")).json();
assert.equal(workspace.id, "editor-test", "Only the disposable editor-test fixture is allowed");
assert(workspace.templates.every(t => t.definition_id === "fixture"));
// Reset only this disposable fixture's scene to make repeated runs deterministic.
const original = await (
  await fetch("http://127.0.0.1:17901/api/v1/project/scenes/editor-test")
).json();
original.document.robots[0].translation_m = [0, 0, 0];
original.document.robots[0].yaw_rad = 0;
delete original.document.robots[0].roll_rad;
delete original.document.robots[0].pitch_rad;
delete original.document.robots[0].scale;
await fetch("http://127.0.0.1:17901/api/v1/project/scenes/editor-test", {
  method: "PUT",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    revision: original.revision,
    document: original.document,
  }),
});
const browser = await chromium.launch({
  channel: "chromium",
  headless: true,
  args: ["--enable-unsafe-swiftshader"],
});
try {
  const page = await browser.newPage({
    viewport: { width: 1600, height: 1000 },
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/api/v1/**", async (route) => {
    const response = await route.fetch({
      url: "http://127.0.0.1:17901" + new URL(route.request().url()).pathname,
    });
    await route.fulfill({ response });
  });
  await page.goto("http://127.0.0.1:15173/projects/editor-test");
  const canvas = page.getByLabel("三维场景画布");
  await canvas.waitFor();
  await page.waitForTimeout(1000);
  const toolbar = page.getByRole("toolbar", { name: "场景工具" });
  const frame = toolbar.getByRole("button", {name:"显示全部对象", exact:true});
  const top = toolbar.getByRole("button", {name:"顶视图", exact:true});
  await expect(frame).toHaveAccessibleDescription("调整视野，显示全部对象和场地");
  await expect(top).toHaveAccessibleDescription("从正上方查看当前目标");
  const box = await canvas.boundingBox();
  await canvas.click({ position: { x: box.width / 2, y: box.height / 2 } });
  await expect(page.getByLabel("实例标识")).toHaveValue("robot-0");
  await page.getByRole("button", { name: "聚焦", exact: true }).click();
  await page.getByRole("button", {name:"吸附", exact:true}).click();
  await page.mouse.move(
    box.x + box.width / 2 + 57,
    box.y + box.height / 2 + 82,
  );
  await page.mouse.down();
  await page.mouse.move(
    box.x + box.width / 2 + 120,
    box.y + box.height / 2 + 115,
    { steps: 20 },
  );
  await page.mouse.up();
  await expect
    .poll(async () =>
      Number(await page.getByLabel("X 位置（米）").inputValue()),
    )
    .not.toBe(0);
  const x = Number(await page.getByLabel("X 位置（米）").inputValue());
  assert(Math.abs(x * 10 - Math.round(x * 10)) < 1e-7);
  console.log("translated X", x);
  await page.getByRole("button", { name: "旋转工具" }).click();
  await top.click();
  await page.waitForTimeout(500);
  const cx = box.x + box.width / 2 + x * 148,
    cy = box.y + box.height / 2;
  await page.mouse.move(cx - 63, cy);
  await page.mouse.down();
  await page.mouse.move(cx - 45, cy - 45, { steps: 20 });
  await page.mouse.up();
  await expect
    .poll(async () =>
      Math.abs(Number(await page.getByLabel("Z 旋转（°）").inputValue())),
    )
    .toBeGreaterThan(1e-6);
  const yaw = Number(await page.getByLabel("Z 旋转（°）").inputValue());
  assert(
    Math.abs(yaw / 15 - Math.round(yaw / 15)) < 1e-7,
  );
  console.log("rotated Z", yaw);
  const save = page.getByRole("button", { name: "保存场景", exact: true });
  await save.click();
  await expect(save).toHaveCount(0);
  await expect(page.getByRole("button", { name: "场景状态：待加载", exact: true })).toBeVisible();
  const saved = await (
    await fetch("http://127.0.0.1:17901/api/v1/project/scenes/editor-test")
  ).json();
  assert(Math.abs(saved.document.robots[0].translation_m[0] - x) < 1e-6);
  assert(Math.abs(saved.document.robots[0].yaw_rad * 180 / Math.PI - yaw) < 1e-6);
  await page.reload();
  await page.getByLabel("三维场景画布").waitFor();
  await page.getByRole("button", { name: "robot-0", exact: true }).click();
  await expect(page.getByLabel("X 位置（米）")).toHaveValue(String(x));
  await expect.poll(async () =>
    Math.abs(Number(await page.getByLabel("Z 旋转（°）").inputValue()) - yaw),
  ).toBeLessThan(1e-6);
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.waitForTimeout(300);
  const resized = await canvas.boundingBox();
  assert(resized.width < box.width);
  await toolbar.evaluate(element => {element.parentElement.style.width = "280px";});
  await expect(frame).toBeVisible();
  await expect(top).toBeVisible();
  await expect(frame.locator(".tool-caption")).toBeHidden();
  await expect.poll(() => toolbar.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await toolbar.evaluate(element => {element.parentElement.style.removeProperty("width");});
  assert.equal(errors.length, 0);
  await page.screenshot({ path: "/tmp/arena-viewport-selected.png" });
  console.log(
    "Passed: WebGL picking, XYZ handle translation, Z rotation, snapping, properties, save/reload and resize.",
  );
  console.log("canvas", box, "errors", errors);
} finally {
  await browser.close();
}
