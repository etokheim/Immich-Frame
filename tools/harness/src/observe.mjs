// Live observation: open the real kiosk URL, capture a timeline of screenshots + scene log.
// usage: node tools/harness/src/observe.mjs <url> <outDir> [seconds=150] [WxH[@dpr]=1480x1040]
import { chromium } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";

const [url, out, secs = "150", vp = "1480x1040"] = process.argv.slice(2);
if (!url || !out) throw new Error("usage: observe.mjs <url> <outDir> [seconds] [WxH@dpr]");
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
const t0 = Date.now();
await page.goto(url);
let i = 0;
while (Date.now() - t0 < Number(secs) * 1000) {
  await page.waitForTimeout(5000);
  const info = await page.evaluate(() => ({
    scenes: [...document.querySelectorAll("[class*='-scene ']")].map((s) => s.className),
    imgs: document.querySelectorAll("img").length,
    state: document.querySelector(".k-state:not([hidden])")?.textContent ?? null,
  }));
  log.push({ t: Date.now() - t0, i, ...info });
  await page.screenshot({ path: `${out}/t${String(i).padStart(3, "0")}.png` });
  i++;
}
writeFileSync(`${out}/log.json`, JSON.stringify(log, null, 1));
await browser.close();
console.log(`captured ${i} shots, ${log.filter((l) => l.console || l.pageerror || l.failed).length} problems`);
