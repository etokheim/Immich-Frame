import type { MotionLevel } from "@frame/shared";
import type { AnimateOptions } from "@frame/theme-api";

/**
 * Motion policy (decision 0005/0006):
 * - full: as authored.
 * - redusert: durations and delays × 0.55, capped at 900 ms per animation.
 * - ingen: non-essential animations jump to their end state; essential ones (crossfades) run as a
 *   ≤ 400 ms fade with no delay.
 */
export function adjustTiming(level: MotionLevel, opts: AnimateOptions): KeyframeAnimationOptions {
  const { essential, ...rest } = opts;
  const duration = typeof rest.duration === "number" ? rest.duration : 0;
  const delay = rest.delay ?? 0;
  if (level === "full") return rest;
  if (level === "redusert") {
    const infinite = rest.iterations === Infinity;
    if (infinite) return rest;
    return { ...rest, duration: Math.min(900, duration * 0.55), delay: delay * 0.55, endDelay: 0 };
  }
  // ingen
  if (essential) return { ...rest, duration: Math.min(400, duration), delay: 0, endDelay: 0, iterations: 1 };
  return { ...rest, duration: 0, delay: 0, endDelay: 0, iterations: 1 };
}

export interface Motion {
  level(): MotionLevel;
  animate(el: Element, keyframes: Keyframe[], opts: AnimateOptions): Promise<void>;
  flip(el: HTMLElement, from: DOMRect, opts: AnimateOptions): Promise<void>;
}

export function createMotion(getLevel: () => MotionLevel): Motion {
  function animate(el: Element, keyframes: Keyframe[], opts: AnimateOptions): Promise<void> {
    const timing = adjustTiming(getLevel(), opts);
    if (typeof (el as HTMLElement).animate !== "function") return Promise.resolve();
    const a = el.animate(keyframes, timing);
    // Safety net: a transition must never wait forever (paused/detached targets, throttled timelines).
    // If the animation has not finished well after its nominal end, force it to its end state.
    const total = Number(timing.duration ?? 0) + Number(timing.delay ?? 0) + Number(timing.endDelay ?? 0);
    const finite = Number.isFinite(total) && timing.iterations !== Infinity;
    let guard: ReturnType<typeof setTimeout> | undefined;
    const watchdog = finite
      ? new Promise<void>((resolve) => {
          guard = setTimeout(() => {
            try {
              if (a.playState !== "finished") a.finish();
            } catch {
              /* ignore */
            }
            resolve();
          }, total + 1500);
        })
      : null;
    const done = a.finished.then(
      () => undefined,
      () => undefined,
    );
    return (watchdog ? Promise.race([done, watchdog]) : done).finally(() => clearTimeout(guard));
  }

  function flip(el: HTMLElement, from: DOMRect, opts: AnimateOptions): Promise<void> {
    const to = el.getBoundingClientRect();
    if (!to.width || !to.height) return Promise.resolve();
    const dx = from.left + from.width / 2 - (to.left + to.width / 2);
    const dy = from.top + from.height / 2 - (to.top + to.height / 2);
    const sx = from.width / to.width;
    const sy = from.height / to.height;
    const base = el.style.transform || "";
    return animate(
      el,
      [{ transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy}) ${base}`.trim() }, { transform: base || "none" }],
      opts,
    );
  }

  return { level: getLevel, animate, flip };
}

/** Jump all finite animations under `root` to their end (used when a transition is aborted). */
export function finishAnimations(root: Element): void {
  for (const a of root.getAnimations({ subtree: true })) {
    const end = a.effect?.getComputedTiming().endTime;
    if (end === Infinity || end === undefined) continue;
    try {
      a.finish();
    } catch {
      /* ignore */
    }
  }
}

export function setAnimationsPaused(root: Element, paused: boolean): void {
  for (const a of root.getAnimations({ subtree: true })) {
    try {
      if (paused && a.playState === "running") a.pause();
      else if (!paused && a.playState === "paused") a.play();
    } catch {
      /* ignore */
    }
  }
}
