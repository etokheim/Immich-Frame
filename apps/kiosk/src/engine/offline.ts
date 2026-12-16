/** Optional: insecure origins, blocked storage/iframes and failed installs still boot online. */
export async function enableOffline(): Promise<void> {
  let cleanup = () => {};
  try {
    const sw = navigator.serviceWorker;
    if (!sw) return;
    const registration = sw.register("/kiosk/sw.js", { scope: "/f/", updateViaCache: "none" });
    if (sw.controller) { void registration.catch(() => {}); return; }
    // The first real display load can warm the cache without requiring the owner to reload.
    await Promise.race([registration.then(() => sw.ready), new Promise<void>(resolve => {
      const timer = setTimeout(resolve, 3000);
      cleanup = () => clearTimeout(timer);
    })]);
    // `ready` may resolve just before clients.claim(); allow the controllerchange to arrive.
    if (!sw.controller) await new Promise<void>(resolve => {
      const done = () => { clearTimeout(timer); sw.removeEventListener("controllerchange",done); resolve(); };
      const timer = setTimeout(done,250);
      sw.addEventListener("controllerchange",done,{once:true});
    });
  } catch { /* progressive enhancement */ }
  finally { cleanup(); }
}

export function forgetOfflinePhotos(ids: string[]): void {
  try { navigator.serviceWorker?.controller?.postMessage({type:"photos_hidden",ids}); }
  catch { /* storage/worker is unavailable in this browsing context */ }
}
