#!/usr/bin/env node
/**
 * Galleriveggen parity review: renders the approved mockup (design/sketches/A-galleriveggen) and the
 * production theme (harness page + mock API) at the same viewport and state, and writes side-by-side
 * PNGs to tools/harness/out/galleriveggen/parity/<viewport>/NN-<state>.png (mockup left, theme right).
 *
 *   node tools/harness/src/parity.mjs [--viewports 860x560,600x800] [--states intro,salon,...]
 *
 * States: intro, salon, diptych, hero, otd, focus («Endeleg snø!», the owner's reference pair),
 * focus-thread (the photo with the longest thread), toast, mid-rehang, mid-sweep, mid-ink.
 * Uses HARNESS_PORT (default 5182) so it does not collide with a full harness run on 5181.
 */
import { createServer as createVite } from "vite";
import { chromium } from "playwright";
import { createServer } from "node:http";
import { createReadStream, existsSync, statSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join, normalize, extname } from "node:path";
import { execFileSync } from "node:child_process";

const here = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const args = process.argv.slice(2);
const arg = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
};
const VIEWPORTS = [
  { name: "1480x1040", width: 1480, height: 1040, dpr: 1 },
  { name: "990x690@1.5", width: 990, height: 690, dpr: 1.5 },
  { name: "860x560", width: 860, height: 560, dpr: 1 },
  { name: "560x560", width: 560, height: 560, dpr: 1 },
  { name: "600x800", width: 600, height: 800, dpr: 1 },
];
const only = arg("viewports", null);
const viewports = only ? VIEWPORTS.filter((v) => only.split(",").some((o) => o === v.name || o === v.name.split("@")[0])) : VIEWPORTS;
const ALL = ["intro", "salon", "diptych", "hero", "otd", "focus", "focus-thread", "toast", "mid-rehang", "mid-sweep", "mid-ink"];
const states = (arg("states", null)?.split(",") ?? ALL).filter((s) => ALL.includes(s));
const outRoot = join(here, "out", "galleriveggen", "parity");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// static server for the sketches (the mockup loads ../assets/fixture.js)
const sketches = join(repo, "design", "sketches");
const MIME = { ".html": "text/html", ".js": "text/javascript", ".jpg": "image/jpeg", ".png": "image/png", ".css": "text/css" };
const stat = createServer((req, res) => {
  const file = normalize(join(sketches, decodeURIComponent((req.url ?? "/").split("?")[0])));
  if (!file.startsWith(sketches) || !existsSync(file) || statSync(file).isDirectory()) {
    res.statusCode = 404;
    return res.end();
  }
  res.setHeader("content-type", MIME[extname(file)] ?? "application/octet-stream");
  createReadStream(file).pipe(res);
});
await new Promise((r) => stat.listen(0, "127.0.0.1", r));
const sk = `http://127.0.0.1:${stat.address().port}/A-galleriveggen/index.html`;

process.env.HARNESS_PORT ??= "5182";
const vite = await createVite({ configFile: join(here, "vite.config.ts") });
await vite.listen();
const base = `http://localhost:${vite.config.server.port}/`;

const browser = await chromium.launch({
  args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--font-render-hinting=none"],
});

const errors = {};
for (const vp of viewports) {
  const dir = join(outRoot, vp.name);
  await rm(dir, { recursive: true, force: true });
  await mkdir(join(dir, "raw"), { recursive: true });
  const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: vp.dpr });
  const errs = (errors[vp.name] = []);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errs.push(`pageerror: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && errs.push(`console: ${m.text()}`));
  const shot = (side, name) => page.screenshot({ path: join(dir, "raw", `${side}-${name}.png`), timeout: 120000 });

  // ---------------------------------------------------------------- mockup
  const MOCK = { intro: 0, salon: 1, diptych: 2, hero: 3, otd: 4 };
  const mock = async (s, interval = 14000) => {
    await page.goto(`${sk}?s=${s}&dev=0&toast=99999999&interval=${interval}`, { timeout: 60000 });
    await page.evaluate(() => document.fonts.ready);
    await page.waitForFunction(() => window.frame && !window.frame.state.busy && window.frame.state.scene, null, { timeout: 60000 });
  };
  for (const st of states) {
    try {
      if (st in MOCK) {
        await mock(MOCK[st]);
        await sleep(st === "otd" ? 600 : 2600);
        await shot("mock", st);
      } else if (st === "focus" || st === "focus-thread") {
        await mock(1);
        await sleep(800);
        await page.evaluate((id) => window.frame.focus(id), st === "focus" ? 1 : 0);
        await sleep(1300);
        await shot("mock", st);
      } else if (st === "toast") {
        await mock(1);
        await sleep(800);
        await page.evaluate(() => window.frame.fireEvent());
        await sleep(1300);
        await shot("mock", st);
      } else if (st.startsWith("mid-")) {
        const tr = { "mid-rehang": ["rehang", 1, 2, 950], "mid-sweep": ["sweep", 2, 3, 1050], "mid-ink": ["ink", 3, 4, 650] }[st];
        await mock(tr[1], 600000);
        await sleep(600);
        await page.evaluate(([to, name]) => void window.frame.go(to, name), [tr[2], tr[0]]);
        await sleep(tr[3]);
        await page.evaluate(() => document.getAnimations().forEach((a) => a.pause()));
        await shot("mock", st);
      }
    } catch (e) {
      errs.push(`mock ${st}: ${e.message}`);
    }
  }

  // ---------------------------------------------------------------- production theme
  const boot = async (opts = {}) => {
    await page.goto(base, { timeout: 120000 });
    await page.waitForFunction(() => document.documentElement.dataset.ready === "1", null, { timeout: 120000 });
    return page.evaluate((o) => window.H.boot(o), { theme: "galleriveggen", ...opts });
  };
  const KIND = { intro: ["nye-bilete"], salon: ["salong"], diptych: ["diptyk", "par"], hero: ["hovud"], otd: ["ein-dag-som-i-dag"] };
  const want = states.filter((s) => s in KIND);
  if (want.length) {
    // walk the fixture programme once and capture the first scene of each kind (entered with a cut)
    let info = await boot({ order: ["c-new", "c-size-2", "c-size-1", "c-otd", "c-size-4"] });
    const done = new Set();
    for (let i = 0; i < 30 && done.size < want.length; i++) {
      const st = want.find((s) => !done.has(s) && KIND[s].includes(info.kind));
      if (st) {
        await sleep(st === "otd" ? 400 : 900);
        await shot("prod", st);
        done.add(st);
      }
      info = await page.evaluate(() => window.H.advance("cut"));
    }
  }
  for (const st of states.filter((s) => s === "focus" || s === "focus-thread")) {
    await boot({ order: ["c-new", "c-mix"] });
    await page.evaluate(() => window.H.advance("cut"));
    await sleep(500);
    await page.evaluate((id) => window.H.openFocus(id), st === "focus" ? "asset-01" : "asset-00");
    await page.locator(".k-focus").waitFor({ state: "visible" });
    await page.waitForFunction(() => !document.querySelector(".k-focus").getAnimations({ subtree: true }).some((a) => a.playState === "running"));
    await shot("prod", st);
  }
  if (states.includes("toast")) {
    await boot({ order: ["c-new", "c-mix"] });
    await page.evaluate(() => window.H.advance("cut"));
    await sleep(500);
    await page.evaluate(() => window.H.emitLike());
    await sleep(1400);
    await shot("prod", "toast");
  }
  const mids = { "mid-rehang": ["omheng", 950], "mid-sweep": ["lyssveip", 1050], "mid-ink": ["blekk", null] };
  for (const st of states.filter((s) => s in mids)) {
    const [tr, ms] = mids[st];
    await boot({ order: st === "mid-ink" ? ["c-size-4", "c-otd"] : ["c-new", "c-mix"] });
    // the sweep starts from the re-hung wall (as in the mockup), not from the delivery pile
    if (st === "mid-sweep") await page.evaluate(() => window.H.advance("cut"));
    await sleep(700);
    await page.evaluate(() => (window.__runs0 = window.H.kiosk.debug.effects?.runs ?? 0));
    await page.evaluate((h) => window.H.startAdvance(h), tr);
    const t0 = Date.now();
    await page.waitForFunction(() => window.H.kiosk.director.transitioning, null, { timeout: 15000 });
    if (ms) await sleep(Math.max(0, ms - (Date.now() - t0)));
    else {
      try {
        await page.waitForFunction("(() => { const f = window.H.kiosk.debug.effects; return f && f.runs - window.__runs0 === 1 && f.progress >= 0.5; })()", null, { timeout: 60000, polling: 16 });
      } catch {
        errs.push(`prod ${st}: mark not reached`);
      }
    }
    await page.evaluate(() => window.H.freeze());
    await shot("prod", st);
    await page.evaluate(() => window.H.unfreeze());
    await page.evaluate(() => window.H.waitAdvance());
  }
  await ctx.close();
  console.log(`${vp.name}: ${errs.length} errors${errs.length ? "\n  " + errs.join("\n  ") : ""}`);
}

await browser.close();
await vite.close();
stat.close();
execFileSync("python3", [join(here, "src", "parity_sheet.py"), outRoot, ...viewports.map((v) => v.name)], { stdio: "inherit" });
process.exit(0);
