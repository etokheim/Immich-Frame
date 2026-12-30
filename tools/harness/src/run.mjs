#!/usr/bin/env node
/**
 * Theme harness runner: `npm run harness [-- --theme galleriveggen] [--viewports 860x560,...] [--skip-fps]`
 * (`--only-nav`: navigation only; `--only-live`: live photos only; `--only-ui`: focus mode, toasts and navigation; `--only-focus`: focus only)
 * Starts the harness page (Vite), drives the engine with the mocked API in headless Chromium
 * (SwiftShader GL) and writes screenshots + summary.json to tools/harness/out/<theme>/.
 */
import { createServer } from "vite";
import { chromium } from "playwright";
import { mkdir, writeFile, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { liveStep } from "./live.mjs";

const here = fileURLToPath(new URL("..", import.meta.url));
const args = process.argv.slice(2);
const arg = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
};
const flag = (name) => args.includes(`--${name}`);
/** Iterate on navigation/overview only (skips scenes, transitions, focus, evening, GL). */
const onlyNav = flag("only-nav");
/** Engine UI only: focus mode, toasts and navigation (skips scene entry, transitions, fps, GL and evening). */
const onlyFocus = flag("only-focus");
const onlyUi = flag("only-ui") || onlyFocus;
/** Iterate on appearance (light/dark), evening dim and the settings page only (decision 0019). */
const onlyAppearance = flag("only-appearance");
/** Iterate on live photos only (decision 0022); `--skip-live` leaves them out. */
const onlyLive = flag("only-live");

const theme = arg("theme", "galleriveggen");
const VIEWPORTS = [
  { name: "1480x1040", width: 1480, height: 1040, dpr: 1 },
  { name: "990x690@1.5", width: 990, height: 690, dpr: 1.5 },
  { name: "860x560", width: 860, height: 560, dpr: 1 },
  { name: "560x560", width: 560, height: 560, dpr: 1 },
  { name: "600x800", width: 600, height: 800, dpr: 1 },
];
const only = arg("viewports", null);
const viewports = only ? VIEWPORTS.filter((v) => only.split(",").includes(v.name) || only.split(",").includes(v.name.split("@")[0])) : VIEWPORTS;
const outRoot = join(here, "out", theme);


const server = await createServer({ configFile: join(here, "vite.config.ts") });
await server.listen();
const base = `http://localhost:${server.config.server.port}/`;

const browser = await chromium.launch({
  args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--font-render-hinting=none"],
});

const summary = { theme, startedAt: new Date().toISOString(), engine: "chromium (SwiftShader GL, headless)", viewports: {} };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;

for (const vp of viewports) {
  const dir = join(outRoot, vp.name);
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  const rec = { shots: [], checks: {}, errors: [], fps: [], e2e: {} };
  summary.viewports[vp.name] = rec;
  const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: vp.dpr });
  let page = await ctx.newPage();
  // the live step stops clips mid-download and asks for one that answers 503: both expected
  let inLive = false;
  page.on("console", (m) => {
    if (inLive && m.text().includes("503")) return;
    if (m.type() === "error" || m.type() === "warning") rec.errors.push(`${m.type()}: ${m.text()}`);
  });
  page.on("pageerror", (e) => rec.errors.push(`pageerror: ${e.message}`));
  page.on("requestfailed", (r) => {
    if (inLive && r.failure()?.errorText === "net::ERR_ABORTED") return;
    rec.errors.push(`requestfailed: ${r.url()}`);
  });
  let n = 0;
  const shot = async (name, check = true) => {
    const file = `${String(n++).padStart(2, "0")}-${name}.png`;
    const s0 = Date.now();
    try {
      await page.screenshot({ path: join(dir, file), timeout: 90000 });
    } catch (err) {
      // software GL under CPU contention can stall a capture once; retry before failing the run
      rec.errors.push(`harness: slow screenshot ${file} (retried)`);
      await page.screenshot({ path: join(dir, file), timeout: 180000 });
    }
    if (Date.now() - s0 > 15000) console.log(`  slow screenshot ${file}: ${Date.now() - s0} ms`);
    rec.shots.push(file);
    if (check) {
      const c = await page.evaluate(() => window.H.checks());
      const bad =
        c.hOverflow || c.printsOutside.length || c.textOverflow.length || c.smallText.length || c.overlaps.length || (c.focus && (c.focus.panelOverflow || c.focus.hidden.length || c.focus.smallTargets.length || c.focus.clipped.length)) || c.chrome;
      rec.checks[file] = bad ? c : "ok";
    }
    return file;
  };
  const boot = async (opts = {}) => {
    // generous: under software GL a page still draining queued effect frames can take long to unload
    await page.goto(base, { timeout: 120000 });
    await page.waitForFunction(() => document.documentElement.dataset.ready === "1", null, { timeout: 120000 });
    return page.evaluate((o) => window.H.boot(o), { theme, ...opts });
  };

  let info;
  if (!onlyNav && !onlyAppearance && !onlyLive) {
  if (!onlyUi) {
  // 1) every scene of every fixture chapter, entered with a cut (entry frames)
  info = await boot();
  await sleep(1500);
  const seen = new Set();
  await shot(`entry-${info.chapterId}-${info.kind}`);
  seen.add(`${info.chapterId}:${info.index}`);
  // one-photo themes (Stille) have a scene per photo: enough steps to reach the last fixture chapter
  for (let i = 0; i < 90; i++) {
    info = await page.evaluate(() => window.H.advance("cut"));
    const key = `${info.chapterId}:${info.index}`;
    if (seen.has(key)) break;
    seen.add(key);
    // «Tilpass tema til bileta»: the vintage chapter is handed to the content-matched Lysbilete theme
    if (info.chapterId === "c-vintage" && info.index === 0) {
      rec.match = { vintage: info.theme, ok: info.theme === "lysbilete" };
      if (!rec.match.ok) failures++;
    }
    await sleep(info.kind === "ein-dag-som-i-dag" ? 300 : 700);
    await shot(`entry-${info.chapterId}-${info.kind}`);
  }
  if (!rec.match) {
    rec.match = { vintage: null, ok: false };
    failures++;
  }

  // 2) mid-transition frames: intro -> salong (omheng with shared prints) -> otd (lyssveip) -> mix (blekk) -> krossfade.
  // WAAPI transitions are sampled on the wall clock; the WebGL wash is sampled on its own progress, because
  // SwiftShader renders it far slower than real time.
  info = await boot();
  await sleep(800);
  const fxDbg = theme === "kino" ? "gl" : "effects";
  const prog = (min, run = 1) => `(() => { const f = window.H.kiosk.debug.${fxDbg}; return f && f.runs - window.__runs0 === ${run} && f.progress >= ${min}; })()`;
  // DOM themes without a WebGL effect are sampled on the wall clock (their own transitions, in run order)
  const DOM_MIDS = {
    kjokkenbordet: { skuv: [{ label: "600ms", ms: 600 }], lyft: [{ label: "650ms", ms: 650 }], samle: [{ label: "900ms", ms: 900 }], flytt: [{ label: "800ms", ms: 800 }], krossfade: [{ label: "330ms", ms: 330 }] },
    stille: { tona: [{ label: "900ms", ms: 900 }], pust: [{ label: "1100ms", ms: 1100 }], krossfade: [{ label: "330ms", ms: 330 }] },
    lysbilete: { karusell: [{ label: "600ms", ms: 600 }], klikk: [{ label: "lamp", ms: 470 }, { label: "drop", ms: 700 }], krossfade: [{ label: "330ms", ms: 330 }] },
    jul: {
      snofall: [{ label: "1300ms", ms: 1300 }],
      sving: [{ label: "900ms", ms: 900 }],
      glod: [{ label: "peak", ms: 800 }, { label: "1300ms", ms: 1300 }],
      krossfade: [{ label: "330ms", ms: 330 }],
    },
    nyttar: {
      glitter: [{ label: "1000ms", ms: 1000 }],
      sprett: [{ label: "800ms", ms: 800 }],
      rakett: [{ label: "1200ms", ms: 1200 }, { label: "1900ms", ms: 1900 }],
      krossfade: [{ label: "330ms", ms: 330 }],
    },
    bursdag: {
      konfetti: [{ label: "900ms", ms: 900 }, { label: "1700ms", ms: 1700 }],
      kast: [{ label: "700ms", ms: 700 }],
      krossfade: [{ label: "330ms", ms: 330 }],
    },
  };
  const MIDS = DOM_MIDS[theme] ??
    (theme === "kino"
      ? {
          lyslekkasje: [{ label: "early", fn: prog(0.3) }, { label: "peak", fn: prog(0.5) }],
          flytande: [{ label: "mid", fn: prog(0.45) }],
          zoom: [{ label: "mid", fn: prog(0.45) }],
          morf: [{ label: "mid", fn: prog(0.45) }],
          krossfade: [{ label: "mid", fn: prog(0.45) }],
        }
      : {
          omheng: [{ label: "950ms", ms: 950 }],
          lyssveip: [{ label: "1050ms", ms: 1050 }],
          blekk: [
            { label: "cover", fn: prog(0.45) },
            // no card when the next chapter is a generic mix or opens with its own title scene: the mark is
            // skipped (not an error) once the reveal pass has started without a card
            {
              label: "card",
              fn: "(() => { const c = document.querySelector('.gv-card'); if (c && !c.hidden && Number(getComputedStyle(c).opacity) > 0.97) return 'shot'; const f = window.H.kiosk.debug.effects; return f && f.runs - window.__runs0 >= 2 ? 'skip' : false; })()",
            },
            { label: "reveal", fn: prog(0.75, 2) },
          ],
          krossfade: [{ label: "330ms", ms: 330 }],
        });
  for (const tr of Object.keys(MIDS)) {
    await page.evaluate((k) => (window.__runs0 = window.H.kiosk.debug[k]?.runs ?? 0), fxDbg);
    await page.evaluate((h) => window.H.startAdvance(h), tr);
    const t0 = Date.now();
    await page.waitForFunction(() => window.H.kiosk.director.transitioning, null, { timeout: 15000 });
    for (const mark of MIDS[tr]) {
      if (mark.fn) {
        try {
          const h = await page.waitForFunction(mark.fn, null, { timeout: 60000, polling: 16 });
          if ((await h.jsonValue()) === "skip") continue;
        } catch {
          rec.errors.push(`harness: mid mark ${tr}/${mark.label} not reached`);
          continue;
        }
      } else {
        const wait = mark.ms - (Date.now() - t0);
        if (wait > 0) await sleep(wait);
      }
      await page.evaluate(() => window.H.freeze());
      await shot(`mid-${tr}-${mark.label}`, false);
      await page.evaluate(() => window.H.unfreeze());
    }
    info = await page.evaluate(() => window.H.waitAdvance());
    await sleep(400);
    await shot(`after-${tr}-${info.kind}`);
  }

  // 3) fps during natural transitions (SwiftShader: indicative only)
  if (!flag("skip-fps")) {
    await boot();
    await sleep(800);
    const FPS_RUN =
      { kjokkenbordet: ["skuv", "lyft", "samle", "skuv", "lyft"], jul: ["sving", "snofall", "glod", "sving", "snofall"],
        nyttar: ["sprett", "glitter", "rakett", "sprett", "glitter"],
        bursdag: ["kast", "konfetti", "kast", "konfetti", "kast"], stille: ["tona", "tona", "pust", "tona", "krossfade"],
        lysbilete: ["karusell", "klikk", "klikk", "klikk", "karusell"] }[theme] ??
      (theme === "kino" ? ["lyslekkasje", "flytande", "zoom", "morf", "flytande"] : ["omheng", "lyssveip", "blekk", "omheng", "lyssveip"]);
    for (const tr of FPS_RUN) {
      const m = await page.evaluate((h) => window.H.measure(h), tr);
      rec.fps.push(m);
      await sleep(600);
    }
    // adaptive guard: did the effect overlay mark this device slow (idle probe or a < 24 fps run)?
    rec.fx = await page.evaluate((k) => {
      const f = window.H.kiosk.debug[k];
      return f ? { slow: f.slow, lastFps: f.lastFps, probeFps: f.probeFps } : null;
    }, fxDbg);
  }

  } // !onlyUi

  // 4) focus mode e2e against the mocked API
  {
    await boot({ order: ["c-new", "c-mix"] });
    await sleep(600);
    const openFocus = async () => {
      const id = await page.evaluate(() => window.H.openFocus());
      await page.locator(".k-focus").waitFor({ state: "visible" });
      await page.waitForFunction(() => window.H.kiosk.focus.photoId !== null &&
        !document.querySelector(".k-focus").getAnimations({ subtree: true }).some((a) => a.playState === "running"));
      return id;
    };
    const waitClosed = () => page.waitForFunction(() => !window.H.kiosk.focus.isOpen && !window.H.kiosk.director.pauseReasons.includes("focus"));
    const id = await openFocus();
    await page.locator(".k-liketext:not(:empty)").waitFor({ state: "visible" });
    await shot("focus-open");
    const e2e = (rec.e2e = { photo: id, steps: [] });
    const step = (name, ok, detail) => {
      e2e.steps.push({ name, ok, detail });
      if (!ok) failures++;
    };
    const checkActions = async (name, selectors) => {
      const issues = await page.evaluate((selectors) => {
        const panel = document.querySelector(".k-panel").getBoundingClientRect();
        const photo = document.querySelector(".k-focus-print img").getBoundingClientRect();
        return selectors.flatMap((selector) => {
          const el = document.querySelector(selector);
          const r = el.getBoundingClientRect();
          const css = getComputedStyle(el);
          const issues = [];
          if (css.visibility !== "visible" || !r.width || !r.height) issues.push("hidden");
          if (el.matches("button") && Math.min(r.width, r.height) < 44) issues.push("small target");
          if (el.textContent.trim() && parseFloat(css.fontSize) < 15.5) issues.push("small type");
          if (r.left < panel.left - 1 || r.right > panel.right + 1 ||
              r.top < panel.top - 1 || r.bottom > panel.bottom + 1) issues.push("outside panel");
          if (el.scrollWidth > el.clientWidth + 1) issues.push("horizontal clipping");
          if (r.left < photo.right && r.right > photo.left && r.top < photo.bottom && r.bottom > photo.top) issues.push("overlaps photo");
          return issues.map((issue) => `${selector}: ${issue}`);
        });
      }, selectors);
      step(name, issues.length === 0, issues);
    };
    await checkActions("photo actions and liker summary fit", [".k-close", ".k-like", ".k-liketext", ".k-more-b"]);
    const paused = await page.evaluate(() => window.H.kiosk.director.pauseReasons);
    step("director paused while focus is open", paused.includes("focus"), paused);
    const like = page.locator(".k-like");
    await like.click();
    await sleep(260);
    await shot("focus-like-anim", false);
    await sleep(900);
    let pressed = await like.getAttribute("aria-pressed");
    let mine = await page.evaluate((pid) => window.H.activityFor(pid).filter((a) => a.type === "like" && a.isMine).length, id);
    step("like toggles on (Likt) and is stored", pressed === "true" && mine === 1 && (await like.textContent()).includes("Likt"), { pressed, mine });
    await like.click();
    await sleep(500);
    pressed = await like.getAttribute("aria-pressed");
    const after = await page.evaluate((pid) => window.H.activityFor(pid).filter((a) => a.type === "like"), id);
    step(
      "unlike deletes only our own like",
      pressed === "false" && after.every((a) => !a.isMine) && after.length >= 0,
      { pressed, remainingLikes: after.map((a) => a.user.name) },
    );
    await like.click();
    await sleep(900);
    const text = "Så fint å sjå dette!";
    await page.fill(".k-compose input", text);
    await page.click(".k-send");
    await sleep(700);
    const shownText = await page.locator(".k-comments li").last().textContent();
    const stored = await page.evaluate((pid) => window.H.activityFor(pid).filter((a) => a.type === "comment" && a.isMine).map((a) => a.comment), id);
    step("typed comment appears in thread and is stored", shownText.includes(text) && stored.includes(text), { shownText, stored });
    await page.locator(".k-chip").nth(2).click();
    await sleep(700);
    const stored2 = await page.evaluate((pid) => window.H.activityFor(pid).filter((a) => a.type === "comment" && a.isMine).length, id);
    step("quick-reply chip posts a comment", stored2 === 2, { mine: stored2 });
    // live reply from someone else lands in the open thread
    await page.evaluate((pid) => window.H.emitComment(pid, "Kjekt å sjå dette att! ❤️"), id);
    await sleep(800);
    await shot("focus-thread");
    const last = await page.locator(".k-comments li").last().textContent();
    step("live comment shows in the open thread", last.includes("Kjekt å sjå"), last);
    // ⋯ menu -> «Skjul frå ramma» -> confirmation; Avbryt keeps the photo (the mock never hides here)
    await page.click(".k-more-b");
    await page.locator(".k-menu").waitFor({ state: "visible" });
    await sleep(200);
    await shot("focus-menu");
    await checkActions("hide menu fits", [".k-menu", ".k-menu-i"]);
    await page.keyboard.press("Escape");
    step("Esc closes the menu and restores focus", await page.locator(".k-more-b:focus[aria-expanded=false]").count() === 1);
    await page.click(".k-more-b");
    await page.click('[data-k="hide"]');
    await page.locator(".k-hide-confirm").waitFor({ state: "visible" });
    await sleep(200);
    await shot("focus-hide-confirm", false);
    await checkActions("hide confirmation fits", [".k-hide-confirm p:first-child", '[data-k="hide-cancel"]', '[data-k="hide-accept"]']);
    await page.click('[data-k="hide-cancel"]');
    const menuState = await page.evaluate(() => ({
      confirm: !document.querySelector(".k-hide-confirm").hidden,
      menu: !document.querySelector(".k-menu").hidden,
      open: window.H.kiosk.focus.isOpen,
    }));
    step("⋯ menu opens the hide confirmation; Avbryt returns to the photo", !menuState.confirm && !menuState.menu && menuState.open, menuState);
    await page.click(".k-close");
    await waitClosed();
    const closed = await page.evaluate(() => ({ open: window.H.kiosk.focus.isOpen, paused: window.H.kiosk.director.pauseReasons }));
    step("Lukk closes and resumes", !closed.open && !closed.paused.includes("focus"), closed);
    // Esc / tap outside
    await openFocus();
    await page.keyboard.press("Escape");
    await waitClosed();
    step("Esc closes", true);
    await openFocus();
    // Use Playwright hit testing: a corner can be covered while the print is still in flight.
    await page.locator(".k-focus-scrim").click({ position: { x: 4, y: 4 } });
    await waitClosed();
    step("tap outside closes", !(await page.evaluate(() => window.H.kiosk.focus.isOpen)));

    if (!onlyFocus) {
    // 5) toast: live activity by someone else
    await page.evaluate(() => window.H.emitLike());
    await sleep(1400);
    await shot("toast-like");
    await sleep(7000);
    await page.evaluate(() => window.H.emitComment(undefined, "For ein fin dag! Kvar var dette?"));
    await sleep(1400);
    await shot("toast-comment");
    }
  }

  if (!onlyUi) {
  // 6) motion "ingen" (crossfade) and captions off, one frame each
  await boot({ motion: "ingen", captions: false, order: ["c-size-1", "c-size-2", "c-size-5"] });
  await sleep(500);
  await shot("ingen-nocaptions-hovud");
  await page.evaluate(() => window.H.startAdvance());
  await sleep(180);
  await shot("ingen-crossfade-mid", false);
  await page.evaluate(() => window.H.waitAdvance());

  // 7) runtime resize (iframe width change): must re-layout instantly
  await boot({ order: ["c-mix"] });
  await sleep(500);
  await page.setViewportSize({ width: Math.max(560, Math.round(vp.width * 0.7)), height: vp.height });
  await sleep(250);
  await shot("resized");
  await page.setViewportSize({ width: vp.width, height: vp.height });

  // 9) GL backend: context loss → DOM, restore → GL again; no WebGL at all → DOM fallback (GL themes only)
  if (theme === "kino" && vp === viewports[0]) {
    const gl = (rec.gl = {});
    await boot({ order: ["c-mix"] });
    await sleep(500);
    gl.before = await page.evaluate(() => window.H.render());
    gl.loseOk = await page.evaluate(() => window.H.loseContext(true));
    await sleep(600);
    gl.lost = await page.evaluate(() => window.H.render());
    await shot("gl-lost-dom");
    gl.advLost = await page.evaluate(() => window.H.advance());
    await sleep(400);
    gl.lostAfter = await page.evaluate(() => window.H.render());
    await shot("gl-lost-advanced");
    await page.evaluate(() => window.H.loseContext(false));
    await sleep(1200);
    gl.restored = await page.evaluate(() => window.H.render());
    await page.evaluate(() => window.H.advance());
    await sleep(600);
    gl.restoredAfter = await page.evaluate(() => window.H.render());
    await shot("gl-restored-advanced");
    await boot({ noGL: true, order: ["c-size-8"] });
    await sleep(600);
    gl.noGL = await page.evaluate(() => window.H.render());
    await shot("nogl-dom-fallback");
    await page.evaluate(() => window.H.advance());
    await sleep(400);
    await shot("nogl-dom-advanced");
    gl.ok =
      gl.before.backend === "gl" && gl.before.canvas && gl.lost.lost && gl.lost.domImages > 0 && gl.lostAfter.domImages > 0 &&
      !gl.restored.lost && gl.restored.domImages === 0 && !gl.restoredAfter.lost && gl.restoredAfter.canvas && gl.restoredAfter.gl && gl.noGL.domImages > 0 && !gl.noGL.canvas;
    if (!gl.ok) failures++;
    console.log(`  gl: ${JSON.stringify(gl)} → ${gl.ok ? "ok" : "FAIL"}`);
  }

  // 8) evening switch Galleriveggen → Kino at a chapter boundary (once, on the first viewport)
  if (vp === viewports[0] && !flag("skip-evening")) {
    const walk = async () => {
      const seq = [];
      let i0 = await page.evaluate(() => window.H.info());
      seq.push(`${i0.theme}:${i0.chapterId}#${i0.index}`);
      for (let k = 0; k < 12; k++) {
        const i = await page.evaluate(() => window.H.advance("cut"));
        seq.push(`${i.theme}:${i.chapterId}#${i.index}`);
        if (i.chapterId !== i0.chapterId) break;
      }
      return seq;
    };
    const ev = (rec.evening = {});
    // a) schedule: 19:59:45 local, evening from 20:00; the 30 s schedule tick lands mid-chapter
    await boot({ theme: "galleriveggen", at: "2026-12-14T19:59:45+01:00", evening: { start: "20:00", end: "06:00" }, order: ["c-size-8", "c-mix"] });
    await sleep(31000);
    ev.schedule = await walk();
    await shot("evening-schedule-kino");
    // b) HA override at noon: evening=true command mid-chapter
    await boot({ theme: "galleriveggen", evening: { start: "20:00", end: "06:00" }, order: ["c-size-8", "c-mix"] });
    await page.evaluate(() => window.H.kiosk.handleEvent({ type: "control", command: { cmd: "evening", value: true } }));
    ev.override = await walk();
    const ok = (seq) => {
      const last = seq[seq.length - 1];
      const before = seq.slice(0, -1);
      return last.startsWith("kino:c-mix#0") && before.length > 1 && before.every((x) => x.startsWith("galleriveggen:c-size-8"));
    };
    ev.ok = ok(ev.schedule) && ok(ev.override);
    if (!ev.ok) failures++;
    console.log(`  evening: schedule ${ev.schedule.join(" → ")} | override ${ev.override.join(" → ")} → ${ev.ok ? "ok" : "FAIL"}`);
  }


  // 8b) content-matched themes (decision 0005): Galleriveggen hands the occasion chapter to this theme at
  // the chapter boundary and takes the next chapter back
  const OCCASION = { jul: "c-jul", nyttar: "c-nyttar", bursdag: "c-bursdag" }[theme];
  if (OCCASION && vp === viewports[0]) {
    await boot({ theme: "galleriveggen", order: ["c-size-3", OCCASION, "c-mix"] });
    const seq = [];
    let i = await page.evaluate(() => window.H.info());
    seq.push(`${i.theme}:${i.chapterId}#${i.index}`);
    for (let k = 0; k < 24 && i.chapterId !== "c-mix"; k++) {
      i = await page.evaluate(() => window.H.advance("cut"));
      seq.push(`${i.theme}:${i.chapterId}#${i.index}`);
      if (i.chapterId === OCCASION && i.index === 0) await shot(`match-${theme}-entry`);
    }
    const ok =
      seq.filter((x) => x.includes(":c-size-3#")).every((x) => x.startsWith("galleriveggen:")) &&
      seq.filter((x) => x.includes(`:${OCCASION}#`)).length > 0 &&
      seq.filter((x) => x.includes(`:${OCCASION}#`)).every((x) => x.startsWith(`${theme}:`)) &&
      seq[seq.length - 1] === "galleriveggen:c-mix#0";
    rec.match = { seq, ok };
    if (!ok) failures++;
    console.log(`  content match: ${seq.join(" → ")} → ${ok ? "ok" : "FAIL"}`);
  }

  } // !onlyUi
  } // !onlyNav

  // 11) appearance (light/dark variants), evening dim and the per-device settings page (decision 0019)
  if (!onlyNav && !onlyUi && !onlyLive && !flag("skip-appearance")) {
    const ap = (rec.appearance = { steps: [] });
    const step = (name, ok, detail) => {
      ap.steps.push({ name, ok, detail });
      if (!ok) failures++;
      if (!ok) console.log(`  appearance FAIL: ${name} ${JSON.stringify(detail)}`);
    };
    const look = () => page.evaluate(() => window.H.look());
    const near = (a, b) => Math.abs(a - b) < 0.01;
    const sceneKey = (i) => (i ? `${i.chapterId}#${i.index}#${i.kind}` : "");
    const order = ["c-size-5", "c-new", "c-mix"];
    // a) always dark
    await boot({ scheme: "dark", order });
    await sleep(900);
    const schemes = await page.evaluate((t) => { const m = window.H.kiosk.runtime.manifest(t); return m.schemes ?? [m.tone]; }, theme);
    const shown = (wanted) => (schemes.includes(wanted) ? wanted : schemes[0]);
    let lk = await look();
    step(`dark appearance shows ${shown("dark")} (${schemes.join("/")})`, lk.theme === theme && lk.scheme === shown("dark") && lk.tone === shown("dark"), lk);
    await shot("scheme-dark");
    // b) evening (HA command) on top: photos and paper dim; a dark wall is not dimmed
    await page.evaluate(() => window.H.kiosk.handleEvent({ type: "control", command: { cmd: "evening", value: true } }));
    await sleep(2300); // the wall overlay fades in over 2 s
    lk = await look();
    const lvl = 0.8;
    if (lk.scheme === "dark") step("evening on a dark wall dims photos and paper only", lk.evening && lk.dimmed && lk.overlay === 0 && near(lk.photoDim, lvl) && (theme === "kino" || /brightness/.test(lk.paperFilter ?? "")), lk);
    else step("evening on a light wall: half on the wall, photos to the level", lk.evening && lk.dimmed && near(lk.overlay, (1 - lvl) / 2) && near(lk.photoDim * (1 - lk.overlay), lvl), lk);
    await shot("scheme-dark-evening");
    // c) light appearance with evening at 60 %
    await boot({ scheme: "light", dim: 0.6, order });
    await sleep(900);
    lk = await look();
    step(`light appearance shows ${shown("light")}`, lk.scheme === shown("light"), lk);
    if (lk.scheme === "light") step("evening on a light wall: overlay 20 %, photos end at 60 %", lk.dimmed && near(lk.overlay, 0.2) && near(lk.photoDim * (1 - lk.overlay), 0.6), lk);
    else step("evening on a dark-only theme leaves the wall alone", lk.dimmed && lk.overlay === 0 && near(lk.photoDim, 0.6), lk);
    await shot("scheme-light-evening");
    // d) a device override switches the appearance live, within the same scene
    if (schemes.length > 1) {
      await boot({ scheme: "light", order });
      await sleep(700);
      const before = await page.evaluate(() => window.H.info());
      await page.evaluate(() => window.H.kiosk.setOverrides({ appearance: "dark" }));
      await sleep(600);
      lk = await look();
      const after = await page.evaluate(() => window.H.info());
      const saved = await page.evaluate(() => [...window.H.api.devices.values()].map((d) => d.overrides));
      step("device override → dark at once, same scene, saved as this device's override", lk.scheme === "dark" && sceneKey(before) === sceneKey(after) && saved.some((o) => o.appearance === "dark"), { lk, before: sceneKey(before), after: sceneKey(after), saved });
      await shot("scheme-live-dark");
    }
    // e) the settings page from the overview's gear, in each scheme the theme has
    for (const sc of schemes.length > 1 ? ["light", "dark"] : [schemes[0]]) {
      await boot({ scheme: sc, order: ["c-mix"], motion: "redusert" });
      await sleep(500);
      await page.evaluate(() => window.H.kiosk.overview.open());
      await page.waitForFunction(() => window.H.kiosk.overview.isOpen);
      await sleep(500);
      if (sc === schemes[0]) await shot(`settings-overview-gear-${sc}`);
      await page.click(".k-ov-gear");
      await page.waitForFunction(() => window.H.kiosk.settingsPage.isOpen && !document.querySelector(".k-set").getAnimations().some((a) => a.playState === "running"));
      await sleep(300);
      await shot(`settings-${sc}`);
      const paused = await page.evaluate(() => window.H.kiosk.director.pauseReasons);
      step(`settings page (${sc}) pauses the slideshow`, paused.includes("settings") || paused.includes("overview"), paused);
      await page.click('[data-row="tempo"] [data-v="roleg"]');
      await page.click('[data-row="motion"] [data-v="ingen"]');
      await sleep(400);
      let eff = await page.evaluate(() => ({ e: window.H.kiosk.effective(), d: window.H.kiosk.device(), log: window.H.api.deviceLog.length, frame: window.H.kiosk.config.settings }));
      step(`tap applies at once and saves as an override (${sc})`, eff.e.tempo === "roleg" && eff.e.motion === "ingen" && eff.d.overrides.tempo === "roleg" && eff.log > 0 && eff.frame.tempo === "normal", { tempo: eff.e.tempo, motion: eff.e.motion, overrides: eff.d.overrides, log: eff.log });
      await sleep(200);
      await shot(`settings-${sc}-changed`);
      await page.click('[data-row="tempo"] [data-v=""]');
      await sleep(400);
      eff = await page.evaluate(() => ({ e: window.H.kiosk.effective(), d: window.H.kiosk.device() }));
      step(`«Standard» clears the override and inherits again (${sc})`, eff.e.tempo === "normal" && !("tempo" in eff.d.overrides) && eff.d.overrides.motion === "ingen", eff.d.overrides);
      await page.evaluate(() => { const s = document.querySelector(".k-set-scroll"); s.scrollTop = s.scrollHeight; });
      await sleep(300);
      await shot(`settings-${sc}-bottom`);
      await page.click(".k-set .k-ov-back");
      await page.waitForFunction(() => !window.H.kiosk.settingsPage.isOpen);
      step(`back returns to the overview (${sc})`, await page.evaluate(() => window.H.kiosk.overview.isOpen), null);
    }
    console.log(`  appearance: ${ap.steps.filter((x) => x.ok).length}/${ap.steps.length}`);
  }

  // 12) live photos (decision 0022): the clip over its still, on the wall and in focus mode
  if (!onlyNav && !onlyUi && !onlyAppearance && !flag("skip-live")) {
    const lv = (rec.live = { steps: [] });
    inLive = true;
    await liveStep({
      theme, page, boot, shot, sleep,
      step: (name, ok, detail) => {
        lv.steps.push({ name, ok, detail });
        if (!ok) failures++;
        if (!ok) console.log(`  live FAIL: ${name} ${JSON.stringify(detail)}`);
      },
    });
    inLive = false;
    console.log(`  live: ${lv.steps.filter((x) => x.ok).length}/${lv.steps.length}`);
  }

  // 10) navigation (decision 0012), notifications (0013) and the overview (0014), on a touch screen
  if (!onlyFocus && !onlyAppearance && !onlyLive) {
    const nav = (rec.nav = { steps: [] });
    const step = (name, ok, detail) => {
      nav.steps.push({ name, ok, detail });
      if (!ok) failures++;
      if (!ok) console.log(`  nav FAIL: ${name} ${JSON.stringify(detail)}`);
    };
    const tctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: vp.dpr, hasTouch: true });
    const tpage = await tctx.newPage();
    tpage.on("console", (m) => {
      if (m.type() === "error" || m.type() === "warning") rec.errors.push(`${m.type()}: ${m.text()}`);
    });
    tpage.on("pageerror", (e) => rec.errors.push(`pageerror: ${e.message}`));
    tpage.on("requestfailed", (r) => rec.errors.push(`requestfailed: ${r.url()}`));
    const mainPage = page;
    page = tpage;
    const cdp = await tctx.newCDPSession(tpage);
    const st = () => tpage.evaluate(() => window.H.navState());
    const until = async (fn, ms = 6000) => {
      const t0 = Date.now();
      let v;
      while (Date.now() - t0 < ms) {
        v = await st();
        if (fn(v)) return v;
        await sleep(100);
      }
      return v;
    };
    const swipe = async (dx, y) => {
      const x0 = Math.round(vp.width / 2 - dx / 2);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: x0, y }] });
      for (let i = 1; i <= 6; i++) {
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: Math.round(x0 + (dx * i) / 6), y: y + i }] });
        await sleep(16);
      }
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    };
    await tpage.goto(base, { timeout: 120000 });
    await tpage.waitForFunction(() => document.documentElement.dataset.ready === "1", null, { timeout: 120000 });
    await tpage.evaluate((o) => window.H.boot(o), { theme, order: ["c-new", "c-mix", "c-size-3", "c-size-4"], motion: "redusert" });
    await sleep(900);

    let s0 = await until((v) => v.badge !== null);
    step("badge shows the seeded unread count", s0.badge === "3" && s0.unread === 3, s0);
    if (["galleriveggen", "jul", "nyttar", "bursdag", "kjokkenbordet"].includes(theme)) step("badge sits beside the clock", s0.badgeAnchored === "clock", s0.badgeAnchored);
    await shot("nav-badge");

    const empty = await tpage.evaluate(() => window.H.emptyPoint());
    step("found empty wall to tap", !!empty, empty);
    if (empty) await tpage.touchscreen.tap(empty.x, empty.y);
    s0 = await until((v) => v.controls, 2000);
    step("tap on empty wall reveals the controls (not focus mode)", s0.controls && !s0.focus, s0);
    await sleep(400);
    await shot("nav-controls");
    s0 = await until((v) => !v.controls, 7000);
    step("controls hide after ~4 s without interaction", !s0.controls, s0);

    const key = (i) => (i ? `${i.chapterId}#${i.index}#${i.kind}` : "");
    const before = (await st()).info;
    await swipe(-Math.round(vp.width * 0.4), Math.round(vp.height * 0.55));
    let s1 = await until((v) => v.info && key(v.info) !== key(before) && !v.info.transitioning, 15000);
    step("swipe right-to-left shows the next scene", key(s1.info) !== key(before) && !s1.focus, { before: key(before), after: key(s1.info) });
    await sleep(500);
    await swipe(Math.round(vp.width * 0.4), Math.round(vp.height * 0.55));
    s1 = await until((v) => v.info && key(v.info) === key(before) && !v.info.transitioning, 15000);
    step("swipe left-to-right returns to the previous scene", key(s1.info) === key(before) && !s1.focus, key(s1.info));
    await sleep(500);
    // a mouse drag works too, and the click it ends with does not open focus mode
    const pp = await tpage.evaluate(() => window.H.photoPoint(0));
    await tpage.mouse.move(pp.x, pp.y);
    await tpage.mouse.down();
    for (let i = 1; i <= 8; i++) await tpage.mouse.move(pp.x - i * Math.round(vp.width * 0.05), pp.y + i);
    await tpage.mouse.up();
    s1 = await until((v) => v.info && key(v.info) !== key(before) && !v.info.transitioning, 15000);
    await sleep(400);
    s1 = await st();
    step("mouse drag from a photo = next, without opening focus", key(s1.info) !== key(before) && !s1.focus, s1);
    await tpage.keyboard.press("ArrowLeft");
    s1 = await until((v) => v.info && key(v.info) === key(before) && !v.info.transitioning, 15000);
    step("ArrowLeft = previous", key(s1.info) === key(before), key(s1.info));
    await tpage.evaluate(() => window.H.kiosk.nav.hide(true));
    await sleep(300);
    // a tap on a photo still opens focus mode
    const pp2 = await tpage.evaluate(() => window.H.photoPoint(0));
    await tpage.touchscreen.tap(pp2.x, pp2.y);
    s1 = await until((v) => v.focus, 4000);
    step("tap on a photo still opens focus mode", s1.focus && !s1.controls, s1);
    await sleep(1200);
    await tpage.click(".k-close");
    await until((v) => !v.focus, 4000);
    await sleep(600);

    // pause / play: this display only (decision 0012), no request to the server
    if (empty) await tpage.touchscreen.tap(empty.x, empty.y);
    await until((v) => v.controls, 2000);
    await tpage.tap(".k-nav-pause");
    s1 = await until((v) => v.paused.includes("user"), 3000);
    step("pause button pauses this display only", s1.paused.includes("user"), s1);
    await sleep(500);
    await shot("nav-controls-paused");
    s1 = await until((v) => !v.controls && v.pausedPill, 7000);
    step("paused pill shows once the bar hides", s1.pausedPill, s1);
    await shot("nav-paused-pill");
    await tpage.tap(".k-paused");
    await until((v) => v.controls, 2000);
    await tpage.tap(".k-nav-pause");
    s1 = await until((v) => !v.paused.includes("user"), 3000);
    step("play resumes", !s1.paused.includes("user"), s1);

    // home -> overview (decision 0020: tabs Nytt · Album · Likt · Varsel · Skjulte)
    await sleep(300);
    await tpage.tap(".k-nav-home");
    s1 = await until((v) => v.overview && v.paused.includes("overview"), 3000);
    step("home opens the overview and pauses the slideshow", s1.overview && s1.paused.includes("overview") && !s1.controls, s1);
    await tpage.waitForFunction(() => document.querySelectorAll(".k-ov-strip [data-id] img").length > 0 && document.querySelectorAll('[data-panel="nytt"] .k-ov-cell').length > 0, null, { timeout: 8000 }).catch(() => {});
    await sleep(1200);
    // touch targets, label clipping and text size in the visible overview chrome
    const ovAudit = () =>
      tpage.evaluate(() => {
        const root = document.querySelector(".k-ov");
        const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !el.closest("[hidden]"); };
        const small = [], clipped = [], tiny = [];
        for (const b of root.querySelectorAll("button")) {
          if (!vis(b)) continue;
          const r = b.getBoundingClientRect();
          if (r.height < 44 || r.width < 44) small.push(`${b.className}:${Math.round(r.width)}x${Math.round(r.height)}`);
        }
        for (const el of root.querySelectorAll(".k-ov-tab span, .k-ov-chip span, .k-ov-segb, .k-ov-back span, .k-ov-title, .k-ov-aname, .k-ov-acount, .k-ov-hdate, .k-ov-unhide")) {
          if (!vis(el)) continue;
          if (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 2) clipped.push(`${el.className || el.tagName}:${el.textContent.trim().slice(0, 24)}`);
        }
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          const el = n.parentElement;
          if (!n.textContent.trim() || !el || !vis(el) || el.closest("[aria-hidden=true]")) continue;
          const fs = parseFloat(getComputedStyle(el).fontSize);
          if (fs < 15) tiny.push(`${el.className || el.tagName}:${fs}`);
        }
        const tabs = root.querySelector(".k-ov-tabs");
        const sr = root.querySelector(".k-ov-scroll").getBoundingClientRect();
        return { small: [...new Set(small)], clipped: [...new Set(clipped)], tiny: [...new Set(tiny)], tabsFit: tabs.scrollWidth <= tabs.clientWidth + 1, contentHeight: Math.round(sr.height) };
      });
    const audits = {};
    const audit = async (name) => {
      const a = await ovAudit();
      audits[name] = a;
      step(`overview ${name}: targets ≥44 px, no clipped labels, text ≥15 px, tabs fit`, !a.small.length && !a.clipped.length && !a.tiny.length && a.tabsFit, a);
    };
    const tab = async (id, wait) => {
      await tpage.tap(`.k-ov-tab[data-tab="${id}"]`);
      if (wait) await tpage.waitForFunction((sel) => [...document.querySelectorAll(sel)].some((e) => e.getBoundingClientRect().width > 0), wait, { timeout: 8000 }).catch(() => {});
      await sleep(700);
    };
    const ov = await tpage.evaluate(() => ({
      tabs: [...document.querySelectorAll(".k-ov-tab")].map((b) => b.dataset.tab).join(","),
      active: document.querySelector('.k-ov-tab[aria-selected="true"]')?.dataset.tab,
      recent: document.querySelectorAll(".k-ov-strip [data-id]").length,
      cells: document.querySelectorAll('[data-panel="nytt"] .k-ov-cell').length,
      months: document.querySelectorAll(".k-ov-month").length,
      years: document.querySelectorAll(".k-ov-year").length,
      thumbsLazy: [...document.querySelectorAll(".k-ov-cell img")].every((i) => i.getAttribute("loading") === "lazy"),
    }));
    step("overview opens on «Nytt»: recent shares and a month timeline", ov.tabs === "nytt,album,likt,varsel,skjulte" && ov.active === "nytt" && ov.recent > 0 && ov.cells > 0 && ov.months > 1 && ov.thumbsLazy, ov);
    s1 = await st();
    step("«Nytt» does not mark notifications seen (only «Varsel» does)", s1.unread === 3, { unread: s1.unread });
    await audit("nytt");
    await shot("overview-top");
    await tpage.evaluate(() => {
      const sc = document.querySelector(".k-ov-scroll");
      const sec = document.querySelector('[data-sec="timeline"]');
      sc.scrollTop = sec.offsetTop - 8;
    });
    await sleep(900);
    await shot("overview-timeline");
    // year jump
    const yr = await tpage.evaluate(() => [...document.querySelectorAll(".k-ov-year[data-year]")].map((b) => b.dataset.year).filter(Boolean)[2] ?? null);
    if (yr) {
      await tpage.tap(`.k-ov-year[data-year="${yr}"]`);
      await sleep(900);
      const first = await tpage.evaluate(() => document.querySelector(".k-ov-month h3")?.textContent ?? "");
      step("year jump starts the timeline at that year", first.includes(yr) || Number(first.match(/\d{4}/)?.[0]) <= Number(yr), { yr, first });
      await shot("overview-year");
    }
    // Album: cards, then one album's photos
    await tab("album", ".k-ov-album img");
    const albums = await tpage.evaluate(() => [...document.querySelectorAll(".k-ov-album")].map((a) => a.querySelector(".k-ov-aname").textContent));
    step("«Album» lists the frame's albums with covers", albums.length >= 3, albums);
    await audit("album");
    await shot("overview-album");
    await tpage.tap(".k-ov-album");
    await tpage.waitForFunction(() => document.querySelectorAll('[data-k="album-grid"] .k-ov-cell img').length > 0, null, { timeout: 8000 }).catch(() => {});
    await sleep(700);
    const inAlbum = await tpage.evaluate(() => ({ title: document.querySelector('[data-k="album-title"]').textContent, cells: document.querySelectorAll('[data-k="album-grid"] .k-ov-cell').length }));
    step("an album opens its photos", inAlbum.cells > 0 && inAlbum.title.length > 0, inAlbum);
    await audit("album-open");
    await shot("overview-album-open");
    // Likt: everyone's likes, newest first; then most liked; then one person and the frame's own
    await tab("likt", '[data-k="liked"] .k-ov-cell img');
    const liked = async () => tpage.evaluate(() => ({
      n: [...document.querySelectorAll('[data-k="liked"] .k-ov-likes span')].map((e) => Number(e.textContent)),
      chips: [...document.querySelectorAll('[data-k="who"] [data-who]')].map((b) => b.dataset.who),
    }));
    let lk = await liked();
    step("«Likt» shows liked photos with counts and a person filter", lk.n.length >= 6 && lk.chips.length >= 5, lk);
    await audit("likt");
    await shot("overview-likt");
    await tpage.tap('.k-ov-segb[data-sort="most"]');
    await sleep(900);
    lk = await liked();
    step("«Mest likt» sorts by like count", lk.n.length > 1 && lk.n.every((v, i) => i === 0 || lk.n[i - 1] >= v) && lk.n[0] >= 3, lk.n);
    await shot("overview-likt-most");
    await tpage.tap('[data-who="mine"]');
    await sleep(900);
    lk = await liked();
    const mineCount = lk.n.length;
    step("«Mine» shows the frame's own likes", mineCount === 3, lk.n);
    await tpage.tap('[data-who="u-kari"]');
    await sleep(900);
    lk = await liked();
    step("a person chip filters to that person's likes", lk.n.length >= 3 && lk.n.length !== mineCount, lk.n);
    await shot("overview-likt-person");
    await tpage.tap('[data-who="all"]');
    await sleep(600);
    // Varsel: likes, comments and new shares; showing it marks the frame's notifications seen
    await tab("varsel", ".k-ov-noteb");
    await sleep(800);
    s1 = await until((v) => v.unread === 0 && v.seen > 0, 4000);
    const notes = await tpage.evaluate(() => ({
      items: document.querySelectorAll(".k-ov-noteb").length,
      shares: document.querySelectorAll('.k-ov-noteb[data-kind="share"]').length,
      unreadMarked: document.querySelectorAll(".k-ov-noteb.unread").length,
    }));
    step("«Varsel» lists likes, comments and new shares", notes.items >= 10 && notes.shares >= 1, notes);
    step("opening «Varsel» marks notifications seen (badge cleared, items still flagged)", s1.unread === 0 && s1.seen >= 17 && notes.unreadMarked === 3, { unread: s1.unread, seen: s1.seen, unreadMarked: notes.unreadMarked });
    await audit("varsel");
    await shot("overview-varsel");
    // Skjulte: veiled until asked; «Vis igjen» puts a photo back
    await tab("skjulte", ".k-ov-hid");
    const hid0 = await tpage.evaluate(() => ({ rows: document.querySelectorAll(".k-ov-hid").length, imgs: document.querySelectorAll(".k-ov-hid img").length }));
    step("«Skjulte» lists hidden photos, veiled until asked", hid0.rows === 2 && hid0.imgs === 0, hid0);
    await audit("skjulte");
    await shot("overview-skjulte");
    await tpage.tap('[data-a="reveal"]');
    await sleep(700);
    await shot("overview-skjulte-revealed");
    await tpage.tap('[data-a="reveal"]');
    await sleep(300);
    const veil = await tpage.evaluate(() => ({ imgs: document.querySelectorAll(".k-ov-hid img").length, toggle: !!document.querySelector('[data-a="reveal"]')?.offsetParent }));
    step("«Skjulte» can veil the photos again", veil.imgs === 0 && veil.toggle, veil);
    await tpage.tap('[data-a="reveal"]');
    await sleep(300);
    await tpage.tap(".k-ov-unhide");
    await tpage.waitForFunction(() => document.querySelectorAll(".k-ov-hid").length === 1, null, { timeout: 4000 }).catch(() => {});
    const hid1 = await tpage.evaluate(() => ({ rows: document.querySelectorAll(".k-ov-hid").length, calls: window.H.api.calls.filter((c) => c.startsWith("unhide:")).length }));
    step("«Vis igjen» shows a photo on the frame again", hid1.rows === 1 && hid1.calls === 1, hid1);
    rec.overviewAudit = audits;
    await tab("nytt", '[data-panel="nytt"] .k-ov-cell');
    // a photo opens focus mode on top; closing it returns to the overview
    await tpage.evaluate(() => document.querySelector('[data-panel="nytt"] .k-ov-cell')?.scrollIntoView({ block: "center" }));
    await sleep(300);
    await tpage.tap('[data-panel="nytt"] .k-ov-cell');
    s1 = await until((v) => v.focus, 4000);
    await sleep(1300);
    step("timeline photo opens focus mode over the overview", s1.focus && s1.overview, s1);
    await shot("overview-focus");
    await tpage.click(".k-close");
    s1 = await until((v) => !v.focus, 4000);
    await sleep(500);
    step("closing focus returns to the overview", !s1.focus && s1.overview, s1);
    await tpage.tap(".k-ov-back");
    s1 = await until((v) => !v.overview, 3000);
    step("«Tilbake til lysbilete» returns to the slideshow and resumes", !s1.overview && !s1.paused.includes("overview") && !s1.paused.includes("focus"), s1);
    // a new comment by someone else: toast + badge again; the badge opens the list
    await tpage.evaluate(() => window.H.emitComment(undefined, "Så kjekt å sjå dette!"));
    s1 = await until((v) => v.badge === "1", 4000);
    step("a new comment by someone else lights the badge", s1.badge === "1", s1);
    await sleep(1600);
    await shot("nav-badge-live");
    await tpage.tap(".k-badge");
    s1 = await until((v) => v.overview && v.unread === 0, 4000);
    step("the badge opens the overview at Varsel and clears it", s1.overview && s1.unread === 0, s1);
    await sleep(700);
    await shot("overview-from-badge");
    // offline: a refetch that fails shows the last first page of the same query with a note; another
    // query (a person not loaded before) shows an error with «Prøv igjen», which recovers once online
    await tpage.evaluate(() => (window.H.api.overviewOffline = true));
    await tpage.tap('[data-tab="varsel"]');
    await tpage.waitForFunction(() => !!document.querySelector('[data-panel="varsel"] .k-ov-offbar:not([hidden]) [data-a="retry"]'), null, { timeout: 4000 }).catch(() => {});
    await sleep(300);
    const offV = await tpage.evaluate(() => {
      const bar = document.querySelector('[data-panel="varsel"] .k-ov-offbar:not([hidden])');
      const first = document.querySelector(".k-ov-noteb");
      return { items: document.querySelectorAll(".k-ov-noteb").length, note: bar?.querySelector(".k-ov-note")?.textContent ?? "", above: !!bar && !!first && bar.getBoundingClientRect().bottom <= first.getBoundingClientRect().top };
    });
    step("offline «Varsel» keeps the last list with a note and a retry above it", offV.items >= 10 && /samband/i.test(offV.note) && offV.above, offV);
    await audit("offline-varsel");
    await shot("overview-offline-varsel");
    await tab("likt", '[data-k="liked"] .k-ov-cell img');
    const other = await tpage.evaluate(() => [...document.querySelectorAll('[data-k="who"] [data-who]')].map((b) => b.dataset.who).find((w) => !["all", "mine", "u-kari"].includes(w)));
    await tpage.tap(`[data-who="${other}"]`);
    await tpage.waitForFunction(() => !!document.querySelector('[data-k="liked-sentinel"] [data-a="retry"]'), null, { timeout: 4000 }).catch(() => {});
    await sleep(300);
    const offL = await tpage.evaluate(() => ({ cells: document.querySelectorAll('[data-k="liked"] .k-ov-cell').length, retry: !!document.querySelector('[data-k="liked-sentinel"] [data-a="retry"]') }));
    step("offline, a filter not loaded before shows an error (not another filter's photos)", offL.cells === 0 && offL.retry, { other, ...offL });
    await audit("offline-likt");
    await shot("overview-offline-likt");
    await tpage.evaluate(() => (window.H.api.overviewOffline = false));
    await tpage.tap('[data-k="liked-sentinel"] [data-a="retry"]');
    await tpage.waitForFunction(() => document.querySelectorAll('[data-k="liked"] .k-ov-cell').length > 0, null, { timeout: 4000 }).catch(() => {});
    const onL = await tpage.evaluate(() => document.querySelectorAll('[data-k="liked"] .k-ov-cell').length);
    step("«Prøv igjen» loads the list once online", onL > 0, onL);
    await tpage.keyboard.press("Escape");
    await until((v) => !v.overview, 3000);
    // idle return: the overview goes back to the slideshow by itself (2 min in production; 2.5 s here)
    await tpage.evaluate((o) => window.H.boot(o), { theme, order: ["c-mix"], motion: "redusert", overviewIdleMs: 2500 });
    await sleep(500);
    await tpage.evaluate(() => window.H.kiosk.overview.open());
    s1 = await until((v) => v.overview, 2000);
    s1 = await until((v) => !v.overview, 6000);
    step("the overview returns to the slideshow after idle", !s1.overview && !s1.paused.includes("overview"), s1);
    page = mainPage;
    await tctx.close();
    console.log(`  nav: ${nav.steps.filter((x) => x.ok).length}/${nav.steps.length}`);
  }

  rec.errors = [...new Set(rec.errors)];
  await ctx.close();
  const fpsTxt = rec.fps.map((f) => `${f.hint}:${f.fps}`).join(" ");
  const bad = Object.entries(rec.checks).filter(([, v]) => v !== "ok").length;
  const fxTxt = rec.fx ? ` (probe ${rec.fx.probeFps} fps, last pass ${rec.fx.lastFps} fps, guard ${rec.fx.slow ? "on → cheap" : "off"})` : "";
  console.log(`${vp.name}: ${rec.shots.length} shots, ${bad} with check findings, ${rec.errors.length} console errors, fps ${fpsTxt}${fxTxt}, e2e ${rec.e2e.steps?.filter((s) => s.ok).length}/${rec.e2e.steps?.length}, vintage match ${rec.match ? (rec.match.ok ? "ok" : `FAIL (${rec.match.vintage})`) : "-"}`);
  // keep partial results if a long run is interrupted
  await writeFile(join(outRoot, "summary.json"), JSON.stringify(summary, null, 2));
}

summary.finishedAt = new Date().toISOString();
await writeFile(join(outRoot, "summary.json"), JSON.stringify(summary, null, 2));
await browser.close();
await server.close();
console.log(`wrote ${join(outRoot, "summary.json")}`);
process.exit(failures ? 1 : 0);
