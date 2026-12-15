// first-boot probe: when do placeholders / previews / prints appear (ms after navigation)
import { chromium } from "playwright";
const [url, vp = "1480x1040", delay = "0"] = process.argv.slice(2);
const [w, h] = vp.split("x").map(Number);
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const page = await browser.newPage({ viewport: { width: w, height: h } });
// optional: simulate a slow proxy (previews arriving `delay` ms late) to exercise the thumbhash placeholders
if (Number(delay) > 0) await page.route(/\/photo\//, async (route) => (await new Promise((r) => setTimeout(r, Number(delay))), route.continue()));
const t0 = Date.now();
const reqs = [];
page.on("requestfinished", (r) => r.url().includes("/photo/") && reqs.push(Date.now() - t0));
await page.addInitScript(() => {
  const t0 = performance.now();
  window.__ev = [];
  let last = "";
  let prevTick = performance.now();
  setInterval(() => {
    const now = performance.now();
    if (now - prevTick > 150) window.__ev.push([Math.round(now - t0), `main thread blocked ${Math.round(now - prevTick)} ms`]);
    prevTick = now;
    const s = JSON.stringify({
      theme: !!document.querySelector(".gv-wall"),
      leaving: document.querySelector(".k-state")?.hasAttribute("data-leaving") ?? null,
      fx: document.querySelector(".k-fx") ? getComputedStyle(document.querySelector(".k-fx")).display : null,
      thumbs: document.querySelectorAll("img.gv-thumb").length,
      real: document.querySelectorAll(".gv-print img:not(.gv-thumb)").length,
      prints: document.querySelectorAll(".gv-print").length,
      state: document.querySelector(".k-state:not([hidden])")?.dataset.state ?? null,
    });
    if (s !== last) window.__ev.push([Math.round(performance.now() - t0), s]), (last = s);
  }, 25);
});
await page.goto(url);
await page.waitForTimeout(1500);
await page.screenshot({ path: process.env.SHOT ?? "/tmp/firstboot-1500ms.png" });
await page.waitForTimeout(7500);
console.log(JSON.stringify(await page.evaluate(() => window.__ev)));
console.log("photo requests finished at", reqs.slice(0, 8));
console.log(
  (await page.evaluate(() => performance.getEntriesByType("resource").map((r) => `${Math.round(r.startTime)}-${Math.round(r.responseEnd)} ${r.name.replace(/.*\/(f|api\/f)\/[^/]+/, "…").slice(-60)}`))).join("\n"),
);
await browser.close();
