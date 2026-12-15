#!/usr/bin/env node
/**
 * Theme harness runner: `npm run harness [-- --theme galleriveggen] [--viewports 860x560,...] [--skip-fps]`
 * Starts the harness page (Vite), drives the engine with the mocked API in headless Chromium
 * (SwiftShader GL) and writes screenshots + summary.json to tools/harness/out/<theme>/.
 */
import { createServer } from "vite";
import { chromium } from "playwright";
import { mkdir, writeFile, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const here = fileURLToPath(new URL("..", import.meta.url));
const args = process.argv.slice(2);
const arg = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
};
const flag = (name) => args.includes(`--${name}`);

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
  const page = await ctx.newPage();
  page.on("console", (m) => {
    if (m.type() === "error" || m.type() === "warning") rec.errors.push(`${m.type()}: ${m.text()}`);
  });
  page.on("pageerror", (e) => rec.errors.push(`pageerror: ${e.message}`));
  page.on("requestfailed", (r) => rec.errors.push(`requestfailed: ${r.url()}`));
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
        c.hOverflow || c.printsOutside.length || c.textOverflow.length || c.smallText.length || c.overlaps.length || (c.focus && (c.focus.panelOverflow || c.focus.hidden.length || c.focus.smallTargets.length || c.focus.clipped.length));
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

  // 1) every scene of every fixture chapter, entered with a cut (entry frames)
  let info = await boot();
  await sleep(1500);
  const seen = new Set();
  await shot(`entry-${info.chapterId}-${info.kind}`);
  seen.add(`${info.chapterId}:${info.index}`);
  for (let i = 0; i < 40; i++) {
    info = await page.evaluate(() => window.H.advance("cut"));
    const key = `${info.chapterId}:${info.index}`;
    if (seen.has(key)) break;
    seen.add(key);
    await sleep(info.kind === "ein-dag-som-i-dag" ? 300 : 700);
    await shot(`entry-${info.chapterId}-${info.kind}`);
  }

  // 2) mid-transition frames: intro -> salong (omheng with shared prints) -> otd (lyssveip) -> mix (blekk) -> krossfade.
  // WAAPI transitions are sampled on the wall clock; the WebGL wash is sampled on its own progress, because
  // SwiftShader renders it far slower than real time.
  info = await boot();
  await sleep(800);
  const fxDbg = theme === "kino" ? "gl" : "effects";
  const prog = (min, run = 1) => `(() => { const f = window.H.kiosk.debug.${fxDbg}; return f && f.runs - window.__runs0 === ${run} && f.progress >= ${min}; })()`;
  const MIDS =
    theme === "kino"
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
        };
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
    const FPS_RUN = theme === "kino" ? ["lyslekkasje", "flytande", "zoom", "morf", "flytande"] : ["omheng", "lyssveip", "blekk", "omheng", "lyssveip"];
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

  // 4) focus mode e2e against the mocked API
  {
    await boot({ order: ["c-new", "c-mix"] });
    await sleep(600);
    const id = await page.evaluate(() => window.H.openFocus());
    await shot("focus-open");
    const e2e = (rec.e2e = { photo: id, steps: [] });
    const step = (name, ok, detail) => {
      e2e.steps.push({ name, ok, detail });
      if (!ok) failures++;
    };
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
    await page.click(".k-close");
    await sleep(1100);
    const closed = await page.evaluate(() => ({ open: window.H.kiosk.focus.isOpen, paused: window.H.kiosk.director.pauseReasons }));
    step("Lukk closes and resumes", !closed.open && !closed.paused.includes("focus"), closed);
    // Esc / tap outside
    await page.evaluate(() => window.H.openFocus());
    await page.keyboard.press("Escape");
    await sleep(1000);
    step("Esc closes", !(await page.evaluate(() => window.H.kiosk.focus.isOpen)));
    await page.evaluate(() => window.H.openFocus());
    // a point on the scrim in every layout (the portrait/small bottom sheet spans the bottom edge)
    await page.mouse.click(4, 4);
    await sleep(1000);
    step("tap outside closes", !(await page.evaluate(() => window.H.kiosk.focus.isOpen)));

    // 5) toast: live activity by someone else
    await page.evaluate(() => window.H.emitLike());
    await sleep(1400);
    await shot("toast-like");
    await sleep(7000);
    await page.evaluate(() => window.H.emitComment(undefined, "For ein fin dag! Kvar var dette?"));
    await sleep(1400);
    await shot("toast-comment");
  }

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

  rec.errors = [...new Set(rec.errors)];
  await ctx.close();
  const fpsTxt = rec.fps.map((f) => `${f.hint}:${f.fps}`).join(" ");
  const bad = Object.entries(rec.checks).filter(([, v]) => v !== "ok").length;
  const fxTxt = rec.fx ? ` (probe ${rec.fx.probeFps} fps, last pass ${rec.fx.lastFps} fps, guard ${rec.fx.slow ? "on → cheap" : "off"})` : "";
  console.log(`${vp.name}: ${rec.shots.length} shots, ${bad} with check findings, ${rec.errors.length} console errors, fps ${fpsTxt}${fxTxt}, e2e ${rec.e2e.steps?.filter((s) => s.ok).length}/${rec.e2e.steps?.length}`);
  // keep partial results if a long run is interrupted
  await writeFile(join(outRoot, "summary.json"), JSON.stringify(summary, null, 2));
}

summary.finishedAt = new Date().toISOString();
await writeFile(join(outRoot, "summary.json"), JSON.stringify(summary, null, 2));
await browser.close();
await server.close();
console.log(`wrote ${join(outRoot, "summary.json")}`);
process.exit(failures ? 1 : 0);
