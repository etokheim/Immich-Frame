import { defineConfig, type ProxyOptions } from "vite";
import react from "@vitejs/plugin-react";

// Production: the server serves dist/index.html for client routes (rooted at "/") and the
// bundle from /admin-assets/*. API calls are absolute "/api/..." on the same origin.
// Dev: Vite on :5175 proxies to the server on :3000. The server rejects writes whose Origin is not
// APP_URL, so the proxy presents the server's own origin (override with FRAME_APP_URL).
const backend = "http://127.0.0.1:3000";
const appUrl = process.env.FRAME_APP_URL ?? "http://localhost:3000";
const proxy: ProxyOptions = {
  target: backend,
  configure: p => p.on("proxyReq", req => { if (req.getHeader("origin")) req.setHeader("origin", appUrl); }),
};

export default defineConfig(({ command }) => ({
  base: command === "build" ? "/admin-assets/" : "/",
  plugins: [react()],
  server: {
    port: 5175,
    strictPort: true,
    proxy: { "/api": proxy, "/f": proxy, "/kiosk": proxy },
  },
  appType: "spa",
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "es2022",
    assetsInlineLimit: 0,
  },
}));
