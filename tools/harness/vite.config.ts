import { defineConfig, type Plugin } from "vite";
import { fileURLToPath } from "node:url";
import { createReadStream, existsSync } from "node:fs";
import { join, normalize } from "node:path";

const repo = fileURLToPath(new URL("../..", import.meta.url));
const photosDir = fileURLToPath(new URL("../../design/sketches/assets/photos", import.meta.url));

/** Serves the sketch photos at /photos/* (the fixture's same-origin stand-in for the image proxy). */
function photos(): Plugin {
  return {
    name: "harness-photos",
    configureServer(server) {
      server.middlewares.use("/photos", (req, res, next) => {
        const file = normalize(join(photosDir, decodeURIComponent((req.url ?? "").split("?")[0]!)));
        if (!file.startsWith(photosDir) || !existsSync(file)) return next();
        res.setHeader("content-type", "image/jpeg");
        res.setHeader("cache-control", "private, max-age=86400");
        createReadStream(file).pipe(res);
      });
    },
  };
}

// Harness page: mounts the kiosk engine with the mocked API.
export default defineConfig({
  root: fileURLToPath(new URL("./page", import.meta.url)),
  publicDir: false,
  plugins: [photos()],
  // no HMR: editing sources during a run must not reload the page under test
  server: { port: Number(process.env.HARNESS_PORT) || 5181, strictPort: true, hmr: false, fs: { allow: [repo] } },
  logLevel: "warn",
});
