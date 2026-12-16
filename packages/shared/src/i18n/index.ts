import { nn } from "./nn.js";

export type MessageKey = keyof typeof nn;
export type Messages = Record<MessageKey, string>;

const catalogs: Record<string, Messages> = { nn };

/** Tiny ICU-less formatter: "{name}" placeholders, plural via "one|other" keys handled by callers. */
export function t(key: MessageKey, params: Record<string, string | number> = {}, locale = "nn"): string {
  const cat = catalogs[locale] ?? nn;
  const template = cat[key] ?? nn[key] ?? key;
  return template.replace(/\{(\w+)\}/g, (_, p: string) => String(params[p] ?? ""));
}

const NUM_WORDS_NN = ["null", "eitt", "to", "tre", "fire", "fem", "seks", "sju", "åtte", "ni", "ti", "elleve", "tolv"];

/** "For eitt år sidan", "For fem år sidan", "For 14 år sidan". */
export function yearsAgoLabel(years: number): string {
  if (years <= 0) return t("time.thisYear");
  const word = years >= 0 && years < NUM_WORDS_NN.length ? NUM_WORDS_NN[years] : String(years);
  return years === 1 ? t("yearsAgo.one", { n: word! }) : t("yearsAgo.other", { n: word! });
}

const MONTHS_NN = ["januar", "februar", "mars", "april", "mai", "juni", "juli", "august", "september", "oktober", "november", "desember"];
const WEEKDAYS_NN = ["sundag", "måndag", "tysdag", "onsdag", "torsdag", "fredag", "laurdag"];

/**
 * "14. desember 2021" from a zone-less ISO string. Formatted from the catalog's own month names rather
 * than Intl, because not every Chromium build ships `nn` locale data (it silently falls back to English).
 */
export function formatTakenDate(iso: string, opts: { withYear?: boolean } = {}): string {
  const [datePart] = iso.split("T");
  const [y, m, d] = (datePart ?? "").split("-").map(Number);
  if (!y || !m || !d || m > 12) return "";
  const base = `${d}. ${MONTHS_NN[m - 1]}`;
  return opts.withYear === false ? base : `${base} ${y}`;
}

/** "Måndag 14. desember" for a local Date (the masthead). */
export function formatDayLong(date: Date): string {
  const w = WEEKDAYS_NN[date.getDay()]!;
  return `${w.charAt(0).toUpperCase()}${w.slice(1)} ${date.getDate()}. ${MONTHS_NN[date.getMonth()]}`;
}

/** "Desember 2021" for a year and 1-based month (timeline headings). */
export function formatMonthYear(year: number, month: number): string {
  const m = MONTHS_NN[month - 1] ?? "";
  return `${m.charAt(0).toUpperCase()}${m.slice(1)} ${year}`;
}

/** "Marit", "Marit og Ola", "Marit, Ola og Kari". */
export function joinNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return t("list.and", { a: names.slice(0, -1).join(", "), b: names[names.length - 1]! });
}

/** "akkurat no", "for 5 minutt sidan", "for ein time sidan", "i går", "for 3 dagar sidan", else a date. */
export function relativeTime(iso: string, now: Date): string {
  const then = new Date(iso);
  const sec = Math.max(0, (now.getTime() - then.getTime()) / 1000);
  if (!Number.isFinite(sec)) return "";
  if (sec < 90) return t("time.justNow");
  const min = Math.round(sec / 60);
  if (min < 60) return t("time.minutes", { n: min });
  const h = Math.round(min / 60);
  if (h < 2) return t("time.hour");
  if (h < 24) return t("time.hours", { n: h });
  const d = Math.round(h / 24);
  if (d < 2) return t("time.yesterday");
  if (d < 7) return t("time.days", { n: d });
  return formatTakenDate(iso.slice(0, 10), { withYear: then.getFullYear() !== now.getFullYear() });
}

/** Whole years between a zone-less ISO taken date and `now` (calendar based). */
export function yearsBetween(takenIso: string, now: Date): number {
  const [y, m, d] = takenIso.slice(0, 10).split("-").map(Number);
  if (!y || !m || !d) return 0;
  let years = now.getFullYear() - y;
  const nm = now.getMonth() + 1, nd = now.getDate();
  if (m > nm || (m === nm && d > nd)) years--;
  return years;
}

export { nn };
