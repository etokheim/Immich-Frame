/**
 * Live photos (decision 0022) in the harness: before / during / after on the wall, the exit paths, focus mode's
 * live button, evening dim, moving prints (Kjøkkenbordet) and an idle wall under motion «ingen».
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

    // b) exits: the clip is gone in the same task
    const exits = {
      next: () => window.H.kiosk.director.next("cut"),
      overview: () => void window.H.kiosk.overview.open(),
      "setting off": () => window.H.kiosk.setOverrides({ livePhotos: false }),
      "motion ingen": () => window.H.kiosk.setOverrides({ motion: "ingen" }),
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
  await shot("live-focus-button");
  const btn = await page.evaluate(() => {
    const b = document.querySelector(".k-live-b"), r = b.getBoundingClientRect(), p = document.querySelector(".k-focus-print img").getBoundingClientRect();
    return { hidden: b.hidden, w: r.width, h: r.height, label: b.getAttribute("aria-label"), inside: r.left >= p.left && r.right <= p.right && r.top >= p.top && r.bottom <= p.bottom };
  });
  step("the live button is on the photo, ≥ 56 px and labelled", !btn.hidden && btn.w >= 56 && btn.h >= 56 && btn.inside && btn.label.length > 5, btn);
  const likes = () => page.evaluate(() => window.H.activityFor(window.H.kiosk.focus.photoId).filter((a) => a.type === "like" && a.isMine).length);
  const l0 = await likes();
  await page.click(".k-live-b");
  await page.click(".k-live-b"); // a double tap on the photo itself would like it
  v = await until(playing);
  step("a tap replays; it neither likes nor closes", v.inDocument === 1 && (await likes()) === l0 && (await page.evaluate(() => window.H.kiosk.focus.isOpen)), { likes: l0 });
  const gone = await page.evaluate(() => (void window.H.kiosk.focus.close(), document.querySelectorAll("video").length));
  step("closing focus removes the clip at once", gone === 0, gone);
  await boot({ live: "fail", order });
  await openFocus();
  await sleep(2000);
  step("a clip that fails takes the button away quietly", await page.evaluate(() => document.querySelector(".k-live-b").hidden && !document.querySelector("video")), null);
  await boot({ order });
  await openFocus();
  await sleep(1500);
  step("no button when live photos are off", await page.evaluate(() => document.querySelector(".k-live-b").hidden), null);

  // g) motion «ingen»: a still, idle wall; the button works. Some scenes move on purpose even then (a memory
  // wall wider than the frame pans, an album changes page), so compare with the same walk without live photos.
  const walk = async (opts) => {
    await boot({ ...opts, motion: "ingen", order: ["c-new", "c-otd", "c-size-3"] });
    const out = [];
    for (let i = 0; i < 5; i++) {
      await sleep(1600);
      out.push({ scene: await page.evaluate(() => window.H.info().kind), ...(await page.evaluate(() => window.H.idle())) });
      await page.evaluate(() => window.H.advance());
    }
    return out;
  };
  const plain = await walk({});
  const withLive = await walk({ live: "all" });
  step("motion «ingen»: no clip, no animation frames, and nothing runs that does not run without live photos",
    withLive.every((r) => !r.frames && !r.videos) && JSON.stringify(withLive) === JSON.stringify(plain), { withLive, plain });
  await page.evaluate(() => window.H.kiosk.director.whenEntered());
  await openFocus(await page.evaluate(() => window.H.info().photos[0]));
  await sleep(1500);
  step("motion «ingen»: focus mode does not autoplay", (await live()).inDocument === 0, null);
  await page.click(".k-live-b");
  v = await until(playing);
  step("motion «ingen»: the button plays the clip", v.inDocument === 1, v);

  // h) this device's settings page
  await boot({ live: "own", motion: "ingen", order });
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
