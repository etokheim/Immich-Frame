import { createContext, useCallback, useContext, useEffect, useState, type AnchorHTMLAttributes, type MouseEvent } from "react";

/** A tiny history router: routes are rooted at "/" (the server serves index.html for client routes). */
interface Router { path: string; search: URLSearchParams; navigate: (to: string, opts?: { replace?: boolean }) => void }
const Ctx = createContext<Router | null>(null);

export function useRouterState(): Router {
  const [loc, setLoc] = useState(() => ({ path: location.pathname, search: location.search }));
  useEffect(() => {
    const sync = () => setLoc({ path: location.pathname, search: location.search });
    addEventListener("popstate", sync);
    return () => removeEventListener("popstate", sync);
  }, []);
  const navigate = useCallback((to: string, opts: { replace?: boolean } = {}) => {
    if (opts.replace) history.replaceState(null, "", to); else history.pushState(null, "", to);
    setLoc({ path: location.pathname, search: location.search });
    if (!to.includes("#")) scrollTo({ top: 0 });
  }, []);
  return { path: loc.path, search: new URLSearchParams(loc.search), navigate };
}

export const RouterProvider = Ctx.Provider;
export function useRouter(): Router {
  const r = useContext(Ctx);
  if (!r) throw new Error("RouterProvider missing");
  return r;
}

export function Link({ to, onClick, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { to: string }) {
  const { navigate } = useRouter();
  const click = (e: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(e);
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    navigate(to);
  };
  return <a href={to} onClick={click} {...rest} />;
}

/** "/frames/:id" style matching. */
export function match(pattern: string, path: string): Record<string, string> | null {
  const p = pattern.split("/").filter(Boolean), s = path.split("/").filter(Boolean);
  if (p.length !== s.length) return null;
  const out: Record<string, string> = {};
  for (let i = 0; i < p.length; i++) {
    const a = p[i]!, b = s[i]!;
    if (a.startsWith(":")) out[a.slice(1)] = decodeURIComponent(b);
    else if (a !== b) return null;
  }
  return out;
}
