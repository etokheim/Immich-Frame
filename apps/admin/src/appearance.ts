import { useEffect, useState } from "react";
import { APPEARANCE_KEY, parseAppearance, resolveAppearance, type Appearance } from "./logic";

/** Admin colour theme: follows the system by default; a manual choice is stored per browser. */
const query = () => (typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : null);
function stored(): Appearance {
  try { return parseAppearance(localStorage.getItem(APPEARANCE_KEY)); } catch { return "system"; }
}
export function applyAppearance(pref: Appearance = stored()) {
  const root = document.documentElement;
  root.dataset.appearance = pref;
  root.dataset.theme = resolveAppearance(pref, !!query()?.matches);
}

/** Apply before the first render and keep following the system while the preference is "system". */
export function initAppearance() {
  applyAppearance();
  query()?.addEventListener("change", () => applyAppearance());
}

export function useAppearance(): [Appearance, (a: Appearance) => void] {
  const [pref, setPref] = useState<Appearance>(stored);
  useEffect(() => { applyAppearance(pref); }, [pref]);
  return [pref, (a: Appearance) => {
    try { if (a === "system") localStorage.removeItem(APPEARANCE_KEY); else localStorage.setItem(APPEARANCE_KEY, a); } catch { /* private mode */ }
    setPref(a);
  }];
}
