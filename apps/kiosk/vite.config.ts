import { defineConfig } from "vite";

// Production assets are served by the server from /kiosk/assets/*; index.html is served for /f/:token.
export default defineConfig(({ command }) => ({
  base: command === "build" ? "/kiosk/" : "/",
  server: {
    port: 5174,
    strictPort: true,
    proxy: { "/api": "http://127.0.0.1:3000" },
  },
  appType: "spa",
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "chrome100",
    assetsInlineLimit: 0,
  },
}));
