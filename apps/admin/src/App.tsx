import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { AdminUser, OnboardingStatus } from "@frame/shared";
import { api, onUnauthorized } from "./api";
import { t } from "./i18n";
import { Link, match, RouterProvider, useRouter, useRouterState } from "./router";
import { AppearanceSwitch, Loading } from "./ui";
import { Onboarding, Login } from "./screens/Auth";
import { FramesList } from "./screens/Frames";
import { FrameDetail } from "./screens/FrameDetail";
import { Users } from "./screens/Users";
import { Account } from "./screens/Account";
import { Instance } from "./screens/Instance";

interface Session { me: AdminUser; refresh: () => Promise<void>; signOut: () => Promise<void> }
const SessionCtx = createContext<Session | null>(null);
export function useSession(): Session {
  const s = useContext(SessionCtx);
  if (!s) throw new Error("Session missing");
  return s;
}

type Boot = { kind: "loading" } | { kind: "anon"; status: OnboardingStatus } | { kind: "user"; me: AdminUser; status: OnboardingStatus };

export function App() {
  const router = useRouterState();
  return <RouterProvider value={router}><Root /></RouterProvider>;
}

function Root() {
  const { path, search, navigate } = useRouter();
  const [boot, setBoot] = useState<Boot>({ kind: "loading" });
  const [bootError, setBootError] = useState(false);

  const load = useCallback(async () => {
    try {
      const status = await api<OnboardingStatus>("/auth/onboarding");
      try {
        const me = await api<AdminUser>("/auth/me");
        setBoot({ kind: "user", me, status });
      } catch {
        setBoot({ kind: "anon", status });
      }
      setBootError(false);
    } catch {
      setBootError(true);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);
  // Signed out (or the session ended): the sign-in rules may have changed meanwhile, so refetch them.
  const signedOut = useCallback(() => {
    setBoot(b => (b.kind === "user" ? { kind: "anon", status: b.status } : b));
    api<OnboardingStatus>("/auth/onboarding").then(status => setBoot(b => (b.kind === "anon" ? { kind: "anon", status } : b))).catch(() => {});
  }, []);
  useEffect(() => onUnauthorized(signedOut), [signedOut]);

  // Route guards keep the query so both auth screens can show an OIDC callback error.
  useEffect(() => {
    if (boot.kind === "anon") {
      const target = boot.status.required ? "/onboarding" : "/login";
      if (path !== target) navigate(target + location.search, { replace: true });
    } else if (boot.kind === "user" && (path === "/login" || path === "/onboarding")) {
      navigate("/", { replace: true });
    }
  }, [boot, path, navigate]);

  if (bootError) return <main className="center-page"><p className="notice notice-error">{t("error.network")}</p></main>;
  if (boot.kind === "loading") return <main className="center-page"><Loading /></main>;
  if (boot.kind === "anon") {
    return boot.status.required
      ? <Onboarding status={boot.status} onDone={load} urlError={search.get("error")} />
      : <Login status={boot.status} onDone={load} />;
  }
  const session: Session = {
    me: boot.me,
    refresh: load,
    signOut: async () => {
      try { await api("/auth/logout", { method: "POST" }); } finally { signedOut(); }
    },
  };
  return (
    <SessionCtx.Provider value={session}>
      <Shell><Routes /></Shell>
    </SessionCtx.Provider>
  );
}

function Routes() {
  const { path } = useRouter();
  const { me } = useSession();
  if (path === "/" || path === "/frames") return <FramesList />;
  const frame = match("/frames/:id", path);
  if (frame) return <FrameDetail id={frame.id!} key={frame.id} />;
  if (path === "/account") return <Account />;
  if (me.role === "admin" && path === "/users") return <Users />;
  if (me.role === "admin" && path === "/instance") return <Instance />;
  return (
    <section className="empty">
      <h1>{t("notFound.title")}</h1>
      <Link to="/" className="btn btn-secondary">{t("notFound.back")}</Link>
    </section>
  );
}

/** Publishes the sticky top bar's real height as --topbar-h so anchored sections scroll clear of it (it wraps on phones). */
function useTopbarHeight() {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const root = document.documentElement;
    const ro = new ResizeObserver(() => root.style.setProperty("--topbar-h", `${Math.ceil(el.getBoundingClientRect().height)}px`));
    ro.observe(el);
    return () => { ro.disconnect(); root.style.removeProperty("--topbar-h"); };
  }, []);
  return ref;
}

function Shell({ children }: { children: ReactNode }) {
  const { me, signOut } = useSession();
  const { path } = useRouter();
  const bar = useTopbarHeight();
  const items: { to: string; label: string; on: boolean }[] = [
    { to: "/", label: t("nav.frames"), on: path === "/" || path.startsWith("/frames") },
    ...(me.role === "admin" ? [
      { to: "/users", label: t("nav.users"), on: path === "/users" },
      { to: "/instance", label: t("nav.instance"), on: path === "/instance" },
    ] : []),
    { to: "/account", label: t("nav.account"), on: path === "/account" },
  ];
  return (
    <div className="shell">
      <a className="skip" href="#main">{t("nav.skip")}</a>
      <header className="topbar" ref={bar}>
        <Link to="/" className="brand" aria-label={t("app.name")}>
          <span className="brand-mark" aria-hidden="true" />
          <span className="brand-name">{t("app.name")}</span>
        </Link>
        <nav className="nav" aria-label="Hovudmeny">
          {items.map(i => <Link key={i.to} to={i.to} aria-current={i.on ? "page" : undefined}>{i.label}</Link>)}
        </nav>
        <div className="who">
          <AppearanceSwitch />
          <span className="who-name" title={me.username}>{me.username}</span>
          <button type="button" className="link-btn" onClick={() => void signOut()}>{t("nav.logout")}</button>
        </div>
      </header>
      <main id="main" className="main" tabIndex={-1}>{children}</main>
    </div>
  );
}
