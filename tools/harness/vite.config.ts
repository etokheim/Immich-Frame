import { defineConfig, type Plugin } from "vite";
import { fileURLToPath } from "node:url";
import { createReadStream, existsSync, statSync } from "node:fs";
import { join, normalize } from "node:path";

const repo = fileURLToPath(new URL("../..", import.meta.url));
const photosDir = fileURLToPath(new URL("../../design/sketches/assets/photos", import.meta.url));

const clipsDir = fileURLToPath(new URL("./assets", import.meta.url));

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
      // live photo clips (decision 0022), with byte ranges like the real endpoint; /motion/fail.webm is a
      // photo whose clip cannot be converted. VP9, because Playwright's Chromium has no H.264 decoder.
      server.middlewares.use("/motion", (req, res) => {
        const file = normalize(join(clipsDir, decodeURIComponent((req.url ?? "").split("?")[0]!)));
        if (!file.startsWith(clipsDir) || !existsSync(file)) {
          res.statusCode = 503;
          return res.end();
        }
        const size = statSync(file).size;
        const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? "");
        const start = m ? Number(m[1]) : 0;
        const end = m?.[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
        res.statusCode = m ? 206 : 200;
        res.setHeader("content-type", "video/webm");
        res.setHeader("accept-ranges", "bytes");
        res.setHeader("content-length", String(end - start + 1));
        if (m) res.setHeader("content-range", `bytes ${start}-${end}/${size}`);
        createReadStream(file, { start, end }).pipe(res);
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
