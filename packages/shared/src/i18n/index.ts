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
  const word = years >= 0 && years < NUM_WORDS_NN.length ? NUM_WORDS_NN[years] : String(years);
  return years === 1 ? t("yearsAgo.one", { n: word! }) : t("yearsAgo.other", { n: word! });
}

/** "14. desember 2021" from a zone-less ISO string. */
export function formatTakenDate(iso: string, opts: { withYear?: boolean } = {}): string {
  const [datePart] = iso.split("T");
  const [y, m, d] = (datePart ?? "").split("-").map(Number);
  if (!y || !m || !d) return "";
  const date = new Date(Date.UTC(y, m - 1, d));
  return new Intl.DateTimeFormat("nn-NO", {
    day: "numeric",
    month: "long",
    ...(opts.withYear === false ? {} : { year: "numeric" }),
    timeZone: "UTC",
  }).format(date);
}

export { nn };
