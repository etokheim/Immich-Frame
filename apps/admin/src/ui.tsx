import { useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from "react";
import { t } from "./i18n";
import { useAppearance } from "./appearance";
import type { Appearance } from "./logic";

export function Button({ variant = "secondary", busy, children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "secondary" | "quiet" | "danger"; busy?: boolean }) {
  return (
    <button type="button" className={`btn btn-${variant}`} aria-busy={busy || undefined} disabled={busy || rest.disabled} {...rest}>
      {busy && <span className="spinner" aria-hidden="true" />}
      {children}
    </button>
  );
}

export function Field({ label, hint, error, children, id }: { label: ReactNode; hint?: ReactNode; error?: string | null; id: string; children: ReactNode }) {
  return (
    <div className={`field${error ? " has-error" : ""}`}>
      <label htmlFor={id}>{label}</label>
      {children}
      {hint && !error && <p className="hint" id={`${id}-hint`}>{hint}</p>}
      {error && <p className="field-error" id={`${id}-error`} role="alert">{error}</p>}
    </div>
  );
}

export function TextInput({ label, hint, error, ...rest }: InputHTMLAttributes<HTMLInputElement> & { label: ReactNode; hint?: ReactNode; error?: string | null }) {
  const id = useId();
  return (
    <Field id={id} label={label} hint={hint} error={error}>
      <input id={id} aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-error` : hint ? `${id}-hint` : undefined} {...rest} />
    </Field>
  );
}

export function Switch({ checked, onChange, label, hint, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode; hint?: ReactNode; disabled?: boolean }) {
  const id = useId();
  return (
    <div className="switch-row">
      <div className="switch-text">
        <span id={`${id}-l`} className="switch-label">{label}</span>
        {hint && <span className="hint" id={`${id}-h`}>{hint}</span>}
      </div>
      <button type="button" role="switch" aria-checked={checked} aria-labelledby={`${id}-l`} aria-describedby={hint ? `${id}-h` : undefined}
        className="switch" disabled={disabled} onClick={() => onChange(!checked)}>
        <span className="switch-knob" aria-hidden="true" />
        <span className="switch-state" aria-hidden="true">{checked ? t("common.on") : t("common.off")}</span>
      </button>
    </div>
  );
}

export function Segmented<T extends string>({ value, options, onChange, label, hint, icons = false, disabled = false }: {
  value: T;
  options: readonly { value: T; label: string; icon?: ReactNode }[];
  onChange: (value: T) => void;
  label: string;
  hint?: string;
  icons?: boolean;
  disabled?: boolean;
}) {
  const id = useId();
  const selected = options.findIndex(o => o.value === value);
  const group = (
    <div className={`segmented${icons ? " segmented-icons" : ""}`} role="radiogroup"
      aria-label={icons ? label : undefined} aria-labelledby={icons ? undefined : id} aria-describedby={hint ? `${id}-h` : undefined}>
      {options.map((o, index) => (
        <button key={o.value} type="button" role="radio" aria-checked={index === selected} disabled={disabled}
          aria-label={o.icon ? o.label : undefined} title={o.icon ? o.label : undefined}
          tabIndex={index === Math.max(selected, 0) ? 0 : -1} onClick={() => onChange(o.value)}
          onKeyDown={e => {
            const direction = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1
              : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
            if (!direction) return;
            e.preventDefault();
            const next = (index + direction + options.length) % options.length;
            const sibling = e.currentTarget.parentElement?.children[next] as HTMLButtonElement | undefined;
            sibling?.focus();
            onChange(options[next]!.value);
          }}>
          {o.icon ?? o.label}
        </button>
      ))}
    </div>
  );
  if (icons && !hint) return group;
  return (
    <div className="segmented-field">
      {!icons && <span className="field-label" id={id}>{label}</span>}
      {group}
      {hint && <p className="hint" id={`${id}-h`}>{hint}</p>}
    </div>
  );
}

export function Notice({ tone = "info", title, children }: { tone?: "info" | "success" | "warn" | "error"; title?: ReactNode; children?: ReactNode }) {
  return (
    <div className={`notice notice-${tone}`} role={tone === "error" ? "alert" : "status"}>
      <span className="notice-mark" aria-hidden="true">{tone === "success" ? "✓" : tone === "error" ? "!" : tone === "warn" ? "!" : "i"}</span>
      <div>
        {title && <p className="notice-title">{title}</p>}
        {children}
      </div>
    </div>
  );
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement("textarea");
    area.value = text; area.setAttribute("readonly", ""); area.style.position = "fixed"; area.style.opacity = "0";
    document.body.append(area); area.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch { ok = false; }
    area.remove();
    return ok;
  }
}

export function CopyButton({ text, label = t("common.copy") }: { text: string; label?: string }) {
  const [state, setState] = useState<"idle" | "ok" | "fail">("idle");
  useEffect(() => {
    if (state === "idle") return;
    const id = setTimeout(() => setState("idle"), 2400);
    return () => clearTimeout(id);
  }, [state]);
  return (
    <>
      <Button onClick={async () => setState((await copyText(text)) ? "ok" : "fail")} className={`btn btn-secondary copy${state === "ok" ? " copied" : ""}`}>
        {state === "ok" ? `✓ ${t("common.copied")}` : label}
      </Button>
      <span className="sr-only" role="status">{state === "ok" ? t("common.copied") : ""}</span>
      {state === "fail" && <p className="field-error" role="alert">{t("common.copyFailed")}</p>}
    </>
  );
}

/** Modal confirm built on <dialog>, so focus trapping and Esc come from the browser. */
export function Confirm({ open, title, body, confirmLabel, tone = "primary", onConfirm, onClose, busy, error, children, confirmDisabled }: {
  open: boolean; title: ReactNode; body?: ReactNode; confirmLabel: string; tone?: "primary" | "danger";
  onConfirm: () => void; onClose: () => void; busy?: boolean; error?: string | null; children?: ReactNode; confirmDisabled?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} className="dialog" onClose={onClose} onCancel={e => { e.preventDefault(); onClose(); }}>
      {open && (
        <form method="dialog" onSubmit={e => { e.preventDefault(); onConfirm(); }}>
          <h2 className="dialog-title">{title}</h2>
          {body && <p>{body}</p>}
          {children}
          {error && <Notice tone="error">{error}</Notice>}
          <div className="actions">
            <Button variant="quiet" onClick={onClose}>{t("common.cancel")}</Button>
            <Button type="submit" variant={tone} busy={busy} disabled={confirmDisabled}>{confirmLabel}</Button>
          </div>
        </form>
      )}
    </dialog>
  );
}

export function PageHead({ kicker, title, lead, actions }: { kicker?: ReactNode; title: ReactNode; lead?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="page-head">
      <div>
        {kicker && <p className="kicker">{kicker}</p>}
        <h1>{title}</h1>
        {lead && <p className="lead">{lead}</p>}
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </header>
  );
}

export const PHONE_QUERY = "(max-width: 640px)";
export function useMedia(query: string): boolean {
  const [hit, setHit] = useState(() => typeof matchMedia === "function" && matchMedia(query).matches);
  useEffect(() => {
    const m = matchMedia(query);
    const on = () => setHit(m.matches);
    on();
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, [query]);
  return hit;
}

/** Advanced options: always open on wide screens (summary hidden), folded behind a disclosure on phones. */
export function Advanced({ summary, children, className = "" }: { summary: ReactNode; children: ReactNode; className?: string }) {
  const phone = useMedia(PHONE_QUERY);
  return (
    <details className={`advanced ${className}`} open={!phone || undefined}>
      <summary>{summary}</summary>
      <div className="advanced-body">{children}</div>
    </details>
  );
}

export function Loading() {
  return <p className="loading" role="status"><span className="spinner" aria-hidden="true" /> {t("common.loading")}</p>;
}

/** Flash a short "Lagra" acknowledgement after an autosaved change. */
export function useFlash(ms = 1800): [boolean, () => void] {
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (!on) return;
    const id = setTimeout(() => setOn(false), ms);
    return () => clearTimeout(id);
  }, [on, ms]);
  return [on, () => setOn(true)];
}

const ICONS: Record<Appearance, ReactNode> = {
  system: <svg viewBox="0 0 20 20" aria-hidden="true"><rect x="2.5" y="3.5" width="15" height="10" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.6" /><path d="M7 17h6M10 13.5V17" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>,
  light: <svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="3.6" fill="none" stroke="currentColor" strokeWidth="1.6" /><path d="M10 1.8v2.2M10 16v2.2M1.8 10H4M16 10h2.2M4.2 4.2l1.6 1.6M14.2 14.2l1.6 1.6M4.2 15.8l1.6-1.6M14.2 5.8l1.6-1.6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>,
  dark: <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M15.8 12.6A6.6 6.6 0 0 1 7.4 4.2a6.6 6.6 0 1 0 8.4 8.4Z" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" /></svg>,
};

/** System / Lyst / Mørkt for the admin itself (not the frame), stored per browser. */
export function AppearanceSwitch() {
  const [pref, setPref] = useAppearance();
  return <Segmented<Appearance> icons label={t("appearance.label")} value={pref} onChange={setPref}
    options={(["system", "light", "dark"] as const).map(value => ({ value, label: t(`appearance.${value}`), icon: ICONS[value] }))} />;
}
