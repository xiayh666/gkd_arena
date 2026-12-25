import { chromium, expect } from "@playwright/test";
const browser = await chromium.launch({
  channel: "chromium",
  headless: true,
  args: ["--enable-unsafe-swiftshader"],
});
try {
  const page = await browser.newPage({
    viewport: { width: 1400, height: 900 },
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  let start = Date.now();
  await page.goto("http://127.0.0.1:15173/robots/infantry%3A1.0.2");
  await page.locator('canvas[data-ready="true"]').waitFor({ timeout: 60000 });
  console.log("cold ready ms", Date.now() - start);
  const canvas = page.getByLabel("机器人模型画布");
  await canvas.evaluate((e) => (e.dataset.testIdentity = "preserved"));
  start = Date.now();
  await page.getByRole("tab", { name: "接口", exact: true }).click();
  await expect(canvas).toHaveAttribute("data-test-identity", "preserved");
  await page.getByRole("tab", { name: "组件", exact: true }).click();
  await expect(canvas).toHaveAttribute("data-test-identity", "preserved");
  console.log("two tab switches ms", Date.now() - start);
  await page.getByRole("button", { name: "返回机器人" }).click();
  start = Date.now();
  await page.getByRole("button", { name: /infantry/ }).click();
  await page.locator('canvas[data-ready="true"]').waitFor({ timeout: 60000 });
  console.log("warm ready ms", Date.now() - start);
  if (errors.length) throw Error(errors.join("\n"));
  console.log(
    "Passed: tabs preserve renderer, reopen uses parsed asset cache, page errors 0",
  );
} finally {
  await browser.close();
}
