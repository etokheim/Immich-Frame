// Live observation: open the real kiosk URL, capture a timeline of screenshots + scene log.
// usage: node tools/harness/src/observe.mjs <url> <outDir> [seconds=150] [WxH[@dpr]=1480x1040] [everyMs=5000]
// Also samples the wall every 100 ms in the page and reports "bare wall" stretches: no print, title,
// wash or loading screen visibly on screen (what reads as a failed load). Early shots at 0.5/1/1.6/2.5/3.5 s
// document the first impression.
import { chromium } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";

const [url, out, secs = "150", vp = "1480x1040", every = "5000"] = process.argv.slice(2);
if (!url || !out) throw new Error("usage: observe.mjs <url> <outDir> [seconds] [WxH@dpr] [everyMs]");
const m = vp.match(/^(\d+)x(\d+)(?:@([\d.]+))?$/);
const [width, height, dpr] = [Number(m[1]), Number(m[2]), Number(m[3] ?? 1)];
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({
  args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"],
});
const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: dpr });
const log = [];
page.on("console", (m) => (m.type() === "error" || m.type() === "warning") && log.push({ t: Date.now(), console: m.type(), text: m.text() }));
page.on("pageerror", (e) => log.push({ t: Date.now(), pageerror: String(e) }));
page.on("requestfailed", (r) => log.push({ t: Date.now(), failed: r.url().replace(/\/f\/[^/]+/, "/f/…").replace(/\/api\/f\/[^/]+/, "/api/f/…"), err: r.failure()?.errorText }));

// in-page probe: what is visibly on the wall, every 100 ms
await page.addInitScript(() => {
  const w = window;
  w.__probe = [];
  const t0 = performance.now();
  const vis = (el) => {
    if (!el || !el.isConnected) return false;
    let o = 1;
    for (let e = el; e && e !== document.body; e = e.parentElement) {
      const cs = getComputedStyle(e);
      if (cs.display === "none" || cs.visibility === "hidden") return false;
      o *= Number(cs.opacity);
      if (o < 0.25) return false;
    }
    return true;
  };
  setInterval(() => {
    const state = document.querySelector(".k-state:not([hidden])");
    const fx = document.querySelector(".k-fx");
    const prints = [...document.querySelectorAll("[class*='-print']")].filter(vis).length;
    const texts = [...document.querySelectorAll(".gv-txt, .gv-card:not([hidden])")].filter(vis).length;
    w.__probe.push({
      t: Math.round(performance.now() - t0),
      prints,
      texts,
      wash: !!fx && getComputedStyle(fx).display !== "none",
      state: state && vis(state) ? state.dataset.state : null,
    });
  }, 100);
});

const t0 = Date.now();
await page.goto(url);
let i = 0;
for (const ms of [500, 1000, 1600, 2500, 3500]) {
  const wait = ms - (Date.now() - t0);
  if (wait > 0) await page.waitForTimeout(wait);
  await page.screenshot({ path: `${out}/early-${String(ms).padStart(4, "0")}ms.png` });
}
while (Date.now() - t0 < Number(secs) * 1000) {
  await page.waitForTimeout(Number(every));
  const info = await page.evaluate(() => ({
    scenes: [...document.querySelectorAll("[class*='-scene ']")].map((s) => s.className),
    imgs: document.querySelectorAll("img").length,
    state: document.querySelector(".k-state:not([hidden])")?.textContent ?? null,
  }));
  log.push({ t: Date.now() - t0, i, ...info });
  await page.screenshot({ path: `${out}/t${String(i).padStart(3, "0")}.png` });
  i++;
}
const probe = await page.evaluate(() => window.__probe);
// bare stretches after the first print appeared
const firstPrint = probe.find((p) => p.prints > 0)?.t ?? null;
const bare = [];
let cur = null;
for (const p of probe) {
  const isBare = firstPrint !== null && p.t > firstPrint && p.prints === 0 && p.texts === 0 && !p.wash && !p.state;
  if (isBare && !cur) cur = { from: p.t, to: p.t };
  else if (isBare) cur.to = p.t;
  else if (cur) {
    bare.push({ ...cur, ms: cur.to - cur.from + 100 });
    cur = null;
  }
}
if (cur) bare.push({ ...cur, ms: cur.to - cur.from + 100 });
const summary = {
  firstPrintMs: firstPrint,
  loadingVisibleMs: probe.filter((p) => p.state === "loading").length * 100,
  bareStretches: bare,
  longestBareMs: Math.max(0, ...bare.map((b) => b.ms)),
  samples: probe.length,
};
writeFileSync(`${out}/log.json`, JSON.stringify(log, null, 1));
writeFileSync(`${out}/probe.json`, JSON.stringify({ summary, probe }));
await browser.close();
console.log(`captured ${i} shots, ${log.filter((l) => l.console || l.pageerror || l.failed).length} problems`);
console.log(JSON.stringify(summary));
