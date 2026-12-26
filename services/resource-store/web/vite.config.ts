import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const service = "http://127.0.0.1:8090";
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: { "/api/": service }
  },
  build: {
    outDir: "../internal/web/static",
    emptyOutDir: true,
    modulePreload: false,
    rollupOptions: {
      output: {
        entryFileNames: "app.js", assetFileNames: "style[extname]",
        chunkFileNames: chunk => chunk.name === "three" ? "three.js" : "viewer.js",
        manualChunks(id) {
          if (id.includes("/node_modules/three/")) return "three";
        }
      }
    }
  }
});
