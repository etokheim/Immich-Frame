import "./styles.css";
import { createKiosk } from "./kiosk.js";
import { httpApi, tokenFromPath } from "./api.js";
import { enableOffline } from "./engine/offline.js";
import { schemeParam } from "./engine/control.js";
import { deviceId } from "./engine/device.js";
import { builtinThemes } from "./themes.js";
import { builtinMusic } from "./music.js";
import { t } from "@frame/shared/i18n";

const root = document.getElementById("kiosk")!;
const params = new URLSearchParams(location.search);
const token = tokenFromPath(location.pathname);

async function boot() {
  if (!token) {
    root.innerHTML = `<div class="k-root"><div class="k-chrome"><div class="k-state"><div class="k-state-card"><p></p></div></div></div></div>`;
    root.querySelector("p")!.textContent = t("state.unknownFrame");
    return;
  }
  const preview = params.get("preview") === "1";
  if (!preview && import.meta.env.PROD) await enableOffline();
  const api = httpApi(token, undefined, undefined, preview);
  try {
    await createKiosk({ root, api, themes: builtinThemes, music: builtinMusic, statusIntervalMs: preview ? 0 : undefined,
      dev: params.has("dev") && params.get("dev") !== "0", scheme: schemeParam(location.search), preview,
      // each browser is its own device with its own overrides (decision 0019); the admin preview is none
      deviceId: preview ? null : deviceId() });
  } catch (err) {
    console.error(err);
    // config failed: retry in a minute unless the frame is unknown (state already shown)
    if (!(err as { unknownFrame?: boolean }).unknownFrame) setTimeout(() => location.reload(), 60000);
    return;
  }
  if (!preview) wakeLock();
  hideIdleCursor();
}

/** Keep the screen on where the browser allows it (re-acquired when the page becomes visible again). */
function wakeLock() {
  const nav = navigator as Navigator & { wakeLock?: { request(type: "screen"): Promise<unknown> } };
  if (!nav.wakeLock) return;
  const req = () => nav.wakeLock!.request("screen").catch(() => {});
  void req();
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) void req();
  });
}

function hideIdleCursor() {
  let t: ReturnType<typeof setTimeout> | undefined;
  const show = () => {
    document.documentElement.classList.remove("k-cursor-hidden");
    clearTimeout(t);
    t = setTimeout(() => document.documentElement.classList.add("k-cursor-hidden"), 3000);
  };
  window.addEventListener("pointermove", show, { passive: true });
  show();
}

void boot();
