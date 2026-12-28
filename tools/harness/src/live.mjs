/**
 * Live photos (decision 0022) in the harness: before / during / after on the wall, the exit paths, focus mode's
 * selector and sound, evening dim, moving prints (Kjøkkenbordet) and motion «ingen».
 */
export async function liveStep({ theme, page, boot, shot, step, sleep }) {
  const live = () => page.evaluate(() => window.H.live());
  const until = async (fn, ms = 15000) => {
    const t0 = Date.now();
    let v = await live();
    while (!fn(v) && Date.now() - t0 < ms) {
      await sleep(60);
      v = await live();
    }
    return v;
  };
  const playing = (v) => v.visible && v.opacity > 0.99 && v.time > 0.8;
  const freeze = (on) => page.evaluate((f) => (f ? window.H.freeze() : window.H.unfreeze()), on);
  const order = ["c-new", "c-mix"];
  // Kino draws its photos in WebGL: clips there play in focus mode only
  const wall = theme !== "kino";

  // music (decision 0023): its own switch in the bar, one track of this theme, room for an opened live photo
  const music = () => page.evaluate(() => window.H.kiosk.music.state());
  const untilMusic = async (fn, ms = 15000) => {
    const t0 = Date.now();
    let m = await music();
    while (!fn(m) && Date.now() - t0 < ms) {
      await sleep(80);
      m = await music();
    }
    return m;
  };
  await boot({ live: "own", order });
  await page.evaluate(() => window.H.kiosk.nav.show());
  await sleep(400);
  const quiet = await music();
  await page.click(".k-nav-music");
  let m = await untilMusic((x) => x.volume > 0.59 && x.time > 0.5);
  const bar = await page.evaluate(() => {
    const n = document.querySelector(".k-nav").getBoundingClientRect();
    const bs = [...document.querySelectorAll(".k-nav-b")].map((b) => { const r = b.getBoundingClientRect(); return { c: b.className, on: b.classList.contains("on"), label: b.getAttribute("aria-label"), w: r.width, h: r.height }; });
    return { fits: n.left >= 0 && n.right <= innerWidth, bs };
  });
  step("music: off at first, on from the bar with this theme's track; six buttons ≥ 44 px fit",
    !quiet.on && m.on && !m.paused && m.time > 0.5 && m.src.includes(theme) && bar.fits && bar.bs.length === 6 && bar.bs.every((b) => b.w >= 44 && b.h >= 44 && b.label) && bar.bs[4].on, { quiet, m, bar });
  await shot("live-music-bar");
  const other = theme === "stille" ? "galleriveggen" : "stille";
  await page.evaluate((id) => window.H.kiosk.setOverrides({ themeId: id, matchContent: false }), other);
  m = await untilMusic((x) => x.theme === other && x.volume > 0.59, 30000);
  step("music follows the theme", m.theme === other && m.src.includes(other) && !m.paused, m);
  await page.evaluate(() => window.H.kiosk.nav.show());
  await page.click(".k-nav-music");
  m = await untilMusic((x) => x.paused);
  step("music off: it fades out and lets go of the file", !m.on && m.paused && m.src === null, m);

  // a) the wall
  await boot({ live: "own", order });
  if (!wall) {
    await sleep(3000);
    const v = await live();
    step("a GL theme plays no clips on the wall", v.maxInDocument === 0 && v.stats.created === 0, v);
  } else {
    await freeze(true);
    await shot("live-1-before");
    await freeze(false);
    let v = await until(playing);
    await freeze(true);
    v = await live();
    const first = v.photo;
    const sorted = v.areas.filter((a) => a.live).sort((a, b) => b.area - a.area).map((a) => a.id);
    step("the largest live photo plays first", first === sorted[0], { first, sorted });
    step("the clip lies exactly on its still", v.off !== null && v.off < 0.6 && v.sameTransform, { off: v.off, sameTransform: v.sameTransform });
    await shot("live-2-during");
    step("the wall is silent and has no buttons on its prints", v.muted && !(await page.evaluate(() => document.querySelector(".k-themes button"))), { muted: v.muted });
    const t0 = v.time;
    await sleep(500);
    v = await live();
    step("paused: the clip holds", v.time === t0 && v.inDocument === 1, { t0, t: v.time });
    await freeze(false);
    v = await until((x) => x.seen.includes(first) && x.photo !== first);
    v = await until((x) => sorted.every((id) => x.seen.includes(id)) && !x.inDocument, 40000);
    step("every live photo in the scene plays once, largest first, one at a time",
      JSON.stringify(v.stats.finished) === JSON.stringify(sorted) && v.stats.created === sorted.length && v.maxInDocument === 1, { finished: v.stats.finished, sorted, created: v.stats.created, max: v.maxInDocument });
    step("nothing is left behind", v.inDocument === 0 && v.leaked === 0 && !v.waiting, v);
    await shot("live-3-after");

    // this display's sound switch is in the control bar, and does not reach the wall
    await boot({ live: "own", order });
    await until(playing);
    await page.evaluate(() => window.H.kiosk.nav.show());
    await sleep(400);
    await page.click(".k-nav-sound");
    v = await live();
    const sw = await page.evaluate(() => { const b = document.querySelector(".k-nav-sound"), r = b.getBoundingClientRect(), n = document.querySelector(".k-nav").getBoundingClientRect(); return { on: b.classList.contains("on"), label: b.getAttribute("aria-label"), w: r.width, h: r.height, fits: n.left >= 0 && n.right <= innerWidth }; });
    step("the bar's sound switch goes on; the wall stays silent", sw.on && sw.fits && sw.w >= 44 && sw.h >= 44 && v.muted, { ...sw, muted: v.muted });
    await shot("live-sound-bar");

    // b) exits: the clip is gone in the same task
    const exits = {
      next: () => window.H.kiosk.director.next("cut"),
      overview: () => void window.H.kiosk.overview.open(),
      "setting off": () => window.H.kiosk.setOverrides({ livePhotos: false }),
      "theme switch": () => window.H.kiosk.setOverrides({ themeId: "stille" }),
      hidden: () => window.H.emit({ type: "photos_hidden", assetIds: [window.H.live().photo] }),
      dispose: () => window.H.kiosk.destroy(),
    };
    for (const [name, fn] of Object.entries(exits)) {
      if (name === "theme switch" && theme === "stille") continue;
      await boot({ live: "own", order });
      await until(playing);
      const r = await page.evaluate(`(() => { const before = window.H.live().inDocument; (${fn})(); return { before, after: document.querySelectorAll("video").length, leaked: window.H.live().leaked }; })()`);
      step(`${name} removes the clip at once`, r.before === 1 && r.after === 0 && r.leaked === 0, r);
    }
    await boot({ live: "own", order });
    await until(playing);
    const vp = page.viewportSize();
    await page.setViewportSize({ width: vp.width - 40, height: vp.height });
    v = await until((x) => x.inDocument === 0, 1000);
    step("resize removes the clip", v.inDocument === 0, v);
    v = await until(playing);
    step("after a resize the next live photo still plays in place", !v.photo || (v.off < 0.6 && v.sameTransform), { photo: v.photo, off: v.off });
    await page.setViewportSize(vp);

    // c) evening: dimmed exactly like the still
    await boot({ live: "own", order, dim: 0.6 });
    await until(playing);
    await freeze(true);
    v = await live();
    step("evening dims the clip like the still", !!v.dim?.clip && v.dim.clip === v.dim.still, v.dim);
    await shot("live-evening");
    await freeze(false);

    // d) a clip that cannot be converted: the still, and no second request
    await boot({ live: "fail", order: ["c-size-2"] });
    v = await until((x) => x.seen.length > 0 && !x.waiting, 8000);
    const created = v.stats.created;
    await page.evaluate(() => window.H.advance("cut"));
    await page.evaluate(() => window.H.advance("cut"));
    await sleep(1500);
    v = await live();
    step("a failed clip never shows and is not asked for again", v.maxInDocument === 0 && v.stats.created === created, { created, now: v.stats.created });
  }

  // e) prints that move during the hold (page turns, the pile turned over): never a clip while they do
  if (theme === "kjokkenbordet") {
    for (const kind of ["album", "bunke"]) {
      let info = await boot({ live: "all", order: kind === "album" ? ["c-otd"] : ["c-size-8", "c-size-7", "c-size-6", "c-mix"] });
      for (let i = 0; i < 12 && info.kind !== kind; i++) info = await page.evaluate(() => window.H.advance("cut"));
      if (info.kind !== kind) {
        step(`found a «${kind}» scene`, false, info);
        continue;
      }
      const seen = { frames: 0, playing: 0, moving: 0, both: 0, after: false, shot: false };
      for (const t0 = Date.now(); Date.now() - t0 < 45000; ) {
        const v = await live();
        const moving = !!v.nextMove && v.nextMove.inMs < 0;
        seen.frames++;
        if (v.inDocument) seen.playing++;
        if (moving) seen.moving++;
        if (moving && v.inDocument) seen.both++;
        if (seen.moving && !v.nextMove && v.visible) seen.after = true;
        if (!seen.shot && playing(v)) {
          seen.shot = true;
          await freeze(true);
          await shot(`live-${kind}`, false);
          await freeze(false);
        }
        if (seen.after) break;
        await sleep(50);
      }
      step(`«${kind}»: no clip while a print turns, and the new print's clip plays afterwards`, seen.moving > 0 && seen.both === 0 && seen.after, seen);
    }
  }

  // f) focus mode
  const openFocus = async (id = "asset-00") => {
    await page.evaluate((x) => window.H.openFocus(x), id);
    await page.locator(".k-focus").waitFor({ state: "visible" });
  };
  await boot({ live: "own", order });
  await openFocus();
  let v = await until(playing);
  await freeze(true);
  v = await live();
  step("focus mode plays the clip when the photo opens", v.inDocument === 1 && v.off < 0.6, v);
  await shot("live-focus-during");
  await freeze(false);
  v = await until((x) => !x.inDocument && !x.photo);
  await sleep(300);
  await shot("live-focus-modes");
  const modes = await page.evaluate(() => {
    const m = document.querySelector(".k-modes"), set = m.querySelector(".k-modes-set").getBoundingClientRect(), p = document.querySelector(".k-focus-print").getBoundingClientRect(), panel = document.querySelector(".k-panel").getBoundingClientRect();
    const bs = [...m.querySelectorAll("button")].map((b) => { const r = b.getBoundingClientRect(); return { w: r.width, h: r.height, l: r.left, r: r.right, b: r.bottom, over: b.scrollWidth - b.clientWidth, name: (b.textContent || b.getAttribute("aria-label")).trim(), on: b.getAttribute("aria-pressed") }; });
    const clear = bs.every((r) => r.l >= 0 && r.r <= innerWidth && r.b <= innerHeight && (r.r <= panel.left || r.b <= panel.top || r.l >= panel.right));
    return { hidden: m.hidden, below: set.top >= p.bottom, clear, bs };
  });
  step("the selector is below the photo, clear of the panel, with buttons ≥ 44 px", !modes.hidden && modes.below && modes.clear && modes.bs.length === 4 && modes.bs.every((b) => b.w >= 44 && b.h >= 44 && b.over <= 0 && b.name) && modes.bs[0].on === "true", modes);
  const likes = () => page.evaluate(() => window.H.activityFor(window.H.kiosk.focus.photoId).filter((a) => a.type === "like" && a.isMine).length);
  const l0 = await likes();
  await page.click('[data-mode="live"]');
  v = await until(playing);
  step("«Levande» again replays, muted; it neither likes nor closes", v.inDocument === 1 && v.muted && (await likes()) === l0 && (await page.evaluate(() => window.H.kiosk.focus.isOpen)), { likes: l0 });
  await page.click(".k-modes-sound");
  v = await live();
  step("sound on: the clip starts over with sound", !v.muted && v.time < 0.6, { muted: v.muted, time: v.time });
  await page.click('[data-mode="boomerang"]');
  await page.waitForFunction(() => document.querySelector("canvas.k-live-focus"), null, { timeout: 15000 });
  const sample = () => page.evaluate(() => { const c = document.querySelector("canvas.k-live-focus"), d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data; let h = 0; for (let i = 0; i < d.length; i += 997) h = (h * 31 + d[i]) | 0; return h; });
  const seen = new Set();
  for (let i = 0; i < 12; i++) { seen.add(await sample()); await sleep(180); }
  const lies = await page.evaluate(() => { const a = document.querySelector("canvas.k-live-focus").getBoundingClientRect(), b = document.querySelector(".k-focus-print img").getBoundingClientRect(); return Math.max(Math.abs(a.left - b.left), Math.abs(a.top - b.top), Math.abs(a.width - b.width), Math.abs(a.height - b.height)); });
  step("boomerang keeps moving, silent, exactly over the still", seen.size >= 5 && (await live()).muted && lies < 0.6, { pictures: seen.size, lies });
  await shot("live-focus-boomerang");
  await page.click('[data-mode="still"]');
  step("«Stillbilete» takes the clip away at once", await page.evaluate(() => !document.querySelector("video, canvas.k-live-focus")), null);
  await page.evaluate(() => window.H.kiosk.focus.close());
  await openFocus();
  await sleep(1500);
  step("the choice is remembered for the next photo", (await live()).inDocument === 0 && (await page.evaluate(() => document.querySelector('[data-mode="still"]').getAttribute("aria-pressed"))) === "true", null);
  await page.click('[data-mode="live"]');
  await until(playing);
  const gone = await page.evaluate(() => (void window.H.kiosk.focus.close(), document.querySelectorAll("video").length));
  step("closing focus removes the clip at once", gone === 0, gone);
  await boot({ live: "fail", order });
  await openFocus();
  await sleep(2000);
  step("a clip that fails takes the selector away quietly", await page.evaluate(() => document.querySelector(".k-modes").hidden && !document.querySelector("video")), null);
  await boot({ order });
  await openFocus();
  await sleep(1500);
  step("no selector when live photos are off", await page.evaluate(() => document.querySelector(".k-modes").hidden), null);

  // g) motion «ingen» is about animations; live photos have their own switch
  if (wall) {
    await boot({ live: "own", motion: "ingen", order });
    v = await until(playing);
    step("motion «ingen»: the clip plays all the same", v.inDocument === 1 && v.off < 0.6, v);
    v = await until((x) => !x.photo && !x.waiting, 40000);
    const still = await page.evaluate(() => window.H.idle());
    step("motion «ingen»: the wall is idle again after the clips", !still.frames && !still.videos, still);
  }

  // h) this device's settings page
  await boot({ live: "own", order });
  await page.evaluate(() => window.H.kiosk.settingsPage.open());
  await sleep(600);
  await page.evaluate(() => document.querySelector('[data-row="livePhotos"]').scrollIntoView({ block: "center" }));
  await sleep(200);
  await shot("live-settings");
  await page.click('[data-row="livePhotos"] [data-v="false"]');
  await sleep(300);
  const st = await page.evaluate(() => ({ eff: window.H.kiosk.effective().livePhotos, o: window.H.kiosk.device().overrides, frame: window.H.kiosk.config.settings.livePhotos,
    pressed: document.querySelector('[data-row="livePhotos"] [aria-pressed="true"]').dataset.v }));
  step("«Av» on this display is stored as false and wins over the frame", st.eff === false && st.o.livePhotos === false && st.frame === true && st.pressed === "false", st);
  await page.click('[data-row="livePhotos"] [data-v=""]');
  await sleep(300);
  step("«Følg standard» inherits again", await page.evaluate(() => window.H.kiosk.effective().livePhotos === true && !("livePhotos" in window.H.kiosk.device().overrides)), null);
}
