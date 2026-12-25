import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
export default defineConfig({
  plugins: [react()],
  server: { proxy: { "/api/v1/resources": "http://127.0.0.1:17901", "/api": { target: "http://127.0.0.1:17900" } } },
  test: { environment: "jsdom", setupFiles: ["./src/test-setup.ts"] },
});
