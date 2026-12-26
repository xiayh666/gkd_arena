import { defineConfig } from "@playwright/test";

const port = process.env.RESOURCE_TEST_PORT || "19187";
const baseURL = "http://127.0.0.1:" + port;
export default defineConfig({
  testDir: "./tests",
  workers: 1,
  use: {
    baseURL, viewport: { width: 1440, height: 960 },
    launchOptions: { args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--no-proxy-server"] }
  },
  webServer: {
    command: "python3 -B tests/serve.py " + port,
    url: baseURL + "/readyz",
    timeout: 60_000,
    gracefulShutdown: { signal: "SIGTERM", timeout: 5000 }
  }
});
