import { expect, test, type Page } from "@playwright/test";

const button = (page: Page, name: string | RegExp) =>
  page.getByRole("button", { name, exact: typeof name === "string" });
const link = (page: Page, name: string) => page.getByRole("link", { name, exact: true });

test("publisher-defined groups, version picker and favorites", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("article")).toHaveCount(2);
  await button(page, "自定义工具").click();
  await expect(page.getByRole("article")).toHaveCount(1);
  await button(page, "切换 夹具套件 版本").click();
  await page.getByRole("menuitem", { name: /v1 ·/ }).click();
  await expect(link(page, "下载 夹具套件 1")).toHaveAttribute("href", /older\/download\?revision=/);
  await button(page, "收藏 夹具套件").click();
  await link(page, "我的收藏").click();
  await page.reload();
  await expect(page.getByRole("article")).toHaveCount(1);
  await button(page, "取消收藏 夹具套件").click();
  await expect(page.getByText(/点击星标/)).toBeVisible();
});

test("saved file searches, real download and no legacy paths", async ({ page }) => {
  const legacy: string[] = [];
  page.on("request", req => {
    if (/\/(catalogs?\b|objects|packages)[/.]/.test(new URL(req.url()).pathname)) legacy.push(req.url());
  });
  await page.goto("/");
  await button(page, "按文件浏览").click();
  await page.getByRole("searchbox").fill("9103");
  await expect(button(page, "查看 型号 9103")).toBeVisible();
  await button(page, "保存当前筛选").click();
  await page.getByRole("textbox", { name: "名称" }).fill("常用配件");
  await button(page, "保存").click();
  await page.reload();
  await button(page, /常用配件/).click();
  const download = page.waitForEvent("download");
  await link(page, "下载 型号 9103").click();
  expect((await download).suggestedFilename()).toBe("part.txt");
  await expect(page.locator("body")).not.toContainText(/(assets\/|objects\/|frontend\/dist)/);
  expect(legacy).toEqual([]);
});

test("filters combine across dimensions and bulk downloads use selected versions", async ({ page }) => {
  await page.goto("/");
  await button(page, "筛选").click();
  await button(page, "OBJ").click();
  await button(page, "演示").click();
  await button(page, "工装").click();
  await button(page, "完成").click();
  await expect(page.getByRole("article")).toHaveCount(1);
  await button(page, "批量下载").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText(/自动包含 1 个依赖/)).toBeVisible();
  const href = await dialog.getByRole("link", { name: /下载 ZIP/ }).getAttribute("href");
  expect(href).toContain("resource=tool&deps=1");
  expect(href).not.toContain("older");
  await dialog.getByLabel("自动包含依赖").uncheck();
  await expect(dialog.getByRole("link", {name:/下载 ZIP/})).not.toHaveAttribute("href", /deps=1/);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});

test("model preview loads only on demand, has stable desktop dimensions and preserves search", async ({ page }) => {
  const models: string[] = [];
  page.on("request", r => { if (r.url().includes("sample.obj")) models.push(r.url()); });
  await page.goto("/");
  await button(page, "查看 夹具套件 2 详情").click();
  const dialog = page.getByRole("dialog");
  const search = page.getByRole("searchbox", { name: "搜索文件", exact: true });
  await search.fill("示教");
  await expect(button(page, "查看 示教夹具")).toBeVisible();
  expect(models).toHaveLength(0);
  await button(page, "查看 示教夹具").click();
  await expect(button(page, "重置视角")).toBeVisible({ timeout: 15000 });
  expect(models).toHaveLength(1);
  await button(page, "返回文件列表").click();
  await expect(search).toHaveValue("示教");
  await dialog.getByRole("tab", { name: "API 接入" }).click();
  await expect(dialog.getByText("/api/v1/resources/tool/files")).toBeVisible();
  await expect(dialog).toHaveCSS("width", "760px");
  await expect(dialog).toHaveCSS("height", "620px");
});

test("retry keeps the last snapshot offline until the service actually responds", async ({ page }) => {
  await page.goto("/#status");
  const state = page.getByRole("heading", { level: 2 });
  const refresh = button(page, "刷新");
  await expect(state).toHaveText("服务在线");
  const status = "**/api/v1/status";
  await page.route(status, route => route.fulfill({ status: 503 }), { times: 1 });
  await refresh.click();
  await expect(state).toHaveText("连接中断");

  let resume!: () => void;
  const gate = new Promise<void>(resolve => { resume = resolve; });
  await page.route(status, async route => {
    await gate;
    await route.continue();
  }, { times: 1 });
  try {
    const pending = page.waitForRequest(status);
    await button(page, "重试").click();
    await pending;
    await expect(refresh).toHaveAttribute("aria-busy", "true");
    await expect(state).toHaveText("连接中断");
  } finally {
    resume();
  }
  await expect(state).toHaveText("服务在线");
});

test("mobile navigation and API explorer work without overflow", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 740 });
  await page.goto("/");
  await button(page, "展开导航").click();
  await link(page, "API 接入").click();
  await button(page, "Python").click();
  await expect(page.getByText(/from urllib.request import urlopen/)).toBeVisible();
  await button(page, "发送请求").click();
  await expect(page.getByText(/HTTP 200/)).toBeVisible();
  expect(await page.locator("main").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  const response = await page.request.get("/api/v1/openapi.json");
  expect((await response.json()).paths["/api/v1/resources/{id}/files/{filename}"].get.operationId).toBe("downloadFile");
});
