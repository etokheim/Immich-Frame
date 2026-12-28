import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { defineConfig, type Plugin } from "vite";

function offlineWorker(): Plugin {
  return {
    name: "frame-offline-worker",
    apply: "build",
    // Run after Vite emits index.html; include lazy chunks, CSS, fonts and other hashed assets.
    // Not the music (decision 0023): tens of MB, and a wall without a network can be silent.
    enforce: "post",
    async generateBundle(_options, bundle) {
      const source = await readFile(new URL("./src/engine/service-worker.js", import.meta.url), "utf8");
      const files = Object.keys(bundle).filter(name => name.startsWith("assets/")).sort();
      const index = bundle["index.html"];
      const version = createHash("sha256").update(source).update(JSON.stringify(files))
        .update(index?.type === "asset" ? index.source : "").digest("hex").slice(0, 20);
      this.emitFile({type: "asset", fileName: "sw.js", source:
        `const VERSION = ${JSON.stringify(version)};\nconst SHELL = ${JSON.stringify(["/kiosk/offline.html", ...files.filter(x => !x.endsWith(".mp3")).map(x => `/kiosk/${x}`)])};\n${source}`});
    },
  };
}

// Production assets are served by the server from /kiosk/assets/*; index.html is served for /f/:token.
export default defineConfig(({ command }) => ({
  plugins: [offlineWorker()],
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