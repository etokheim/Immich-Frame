import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Production: the server serves dist/index.html for client routes (rooted at "/") and the
// bundle from /admin-assets/*. API calls are absolute "/api/..." on the same origin.
const backend = "http://127.0.0.1:3000";
export default defineConfig(({ command }) => ({
  base: command === "build" ? "/admin-assets/" : "/",
  plugins: [react()],
  server: {
    port: 5175,
    strictPort: true,
    proxy: { "/api": backend, "/f": backend, "/kiosk": backend },
  },
  appType: "spa",
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "es2022",
    assetsInlineLimit: 0,
  },
}));
