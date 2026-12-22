/**
 * @license MIT
 * Vendored from Freshbos (https://github.com/wesbos/freshbos) at commit 80e65030bbfa26f36030f5687bbed747009303db,
 * file src/shared/expense-duplicates.ts. MIT License, Copyright (c) 2026 Freshbos contributors.
 * See lib/vendor/freshbos/LICENSE. Changes from upstream: import path ./business changed to ./business-minor.
 */
/* eslint-disable hone-comments/no-comments -- upstream source kept verbatim; see lib/vendor/freshbos/UPSTREAM.md */
/**
 * Duplicate expense detection (#301), shared by the Expenses page, the duplicate check before saving
 * (/api/expenses/duplicates/check), emailed receipts and bank feeds.
 *
 * Two expenses look like duplicates when they cost the same, in the same currency, within a few
 * days, from the same or a similar merchant ("AMZN Mktp US" and "Amazon" are one merchant), or
 * when they carry the same receipt file. Each match has a score (0-100) and the reasons behind it,
 * so the app can say why it was flagged. How close is close enough is the business's sensitivity
 * (Settings → Expenses: strict, balanced or loose, or off).
 */
import { fromMinor } from "./business-minor";

export const DUPLICATE_SENSITIVITIES = ["off", "strict", "balanced", "loose"] as const;
export type DuplicateSensitivity = (typeof DUPLICATE_SENSITIVITIES)[number];
export const DEFAULT_DUPLICATE_SENSITIVITY: DuplicateSensitivity = "balanced";

/** How far apart two dates may be, and the lowest score that is flagged, per sensitivity. */
export const SENSITIVITY_RULES: Record<
  Exclude<DuplicateSensitivity, "off">,
  { days: number; minScore: number; label: string; description: string }
> = {
  strict: {
    days: 0,
    minScore: 95,
    label: "Strict",
    description: "Same amount, same date and the same merchant (or the same receipt file).",
  },
  balanced: {
    days: 3,
    minScore: 70,
    label: "Balanced",
    description:
      "Same amount within 3 days, from the same or a similar merchant (or the same receipt file).",
  },
  loose: {
    days: 7,
    minScore: 55,
    label: "Loose",
    description: "Same amount within a week, from a similar merchant (or the same receipt file).",
  },
};

export function normalizeSensitivity(value: unknown): DuplicateSensitivity {
  return (DUPLICATE_SENSITIVITIES as readonly string[]).includes(String(value))
    ? (value as DuplicateSensitivity)
    : DEFAULT_DUPLICATE_SENSITIVITY;
}

/** The widest date window any sensitivity uses: what a server query needs to look at. */
export const MAX_DUPLICATE_DAYS = 7;

// ---------------------------------------------------------------------------
// Merchants
// ---------------------------------------------------------------------------

/** Short forms bank feeds and card statements use for well-known merchants. */
const MERCHANT_ALIASES: Record<string, string> = {
  amzn: "amazon",
  "amazon com": "amazon",
  "amazon mktplace": "amazon",
  "amazon marketplace": "amazon",
  goog: "google",
  msft: "microsoft",
  "apple com bill": "apple",
  "apple com": "apple",
  wmt: "walmart",
  "wal mart": "walmart",
  "uber trip": "uber",
  "uber eats": "uber eats",
  "starbucks coffee": "starbucks",
};

/** Words that say nothing about who was paid. */
const NOISE_WORDS = new Set([
  "inc",
  "llc",
  "ltd",
  "limited",
  "corp",
  "corporation",
  "co",
  "company",
  "the",
  "com",
  "net",
  "org",
  "io",
  "www",
  "gmbh",
  "sarl",
  "plc",
  "pty",
  "bv",
  "us",
  "usa",
  "ca",
  "uk",
  "mktp",
  "mktplace",
  "marketplace",
  "pos",
  "purchase",
  "debit",
  "credit",
  "card",
  "visa",
  "mastercard",
  "ach",
  "payment",
  "pmt",
  "online",
  "store",
  "bill",
  "recurring",
  "sq",
  "tst",
  "sp",
  "pp",
  "paypal",
]);

/**
 * A merchant name reduced to what identifies it: lowercase, accents, card processor prefixes
 * ("SQ *", "TST*", "PAYPAL *"), store numbers, reference codes and words like Inc or Mktp dropped,
 * and well-known short forms spelled out. "AMZN Mktp US*2K4AB1" and "Amazon.com, Inc." are both
 * "amazon".
 */
export function normalizeMerchant(name: string | null | undefined): string {
  let s = String(name ?? "")
    .normalize("NFKD")
    .replaceAll(/[̀-ͯ]/g, "")
    .toLowerCase();
  // A reference after "*" ("AMZN Mktp US*2K4AB1", "SQ *JOES COFFEE" keeps the name before or after).
  s = s.replaceAll(/\*\s*[a-z0-9]*\d[a-z0-9]*/g, " ");
  s = s
    .replaceAll(/https?:\/\/\S+/g, " ")
    // "Joe's" is "joes".
    .replaceAll(/['\u2019`]/g, "")
    .replaceAll(/[^a-z0-9]+/g, " ")
    // Store numbers, card digits and dates.
    .replaceAll(/\b[a-z]*\d[a-z0-9]*\b/g, " ")
    .replaceAll(/\s+/g, " ")
    .trim();
  for (const [from, to] of Object.entries(MERCHANT_ALIASES)) {
    s = s.replaceAll(new RegExp(`\\b${from}\\b`, "g"), to);
  }
  const words = s.split(" ").filter((w) => w && !NOISE_WORDS.has(w));
  // "amazon amazon" (an alias next to the name) is one word.
  return words.filter((w, i) => w !== words[i - 1]).join(" ");
}

function bigrams(s: string): Map<string, number> {
  const out = new Map<string, number>();
  const t = s.replaceAll(" ", "");
  for (let i = 0; i < t.length - 1; i++) {
    const g = t.slice(i, i + 2);
    out.set(g, (out.get(g) ?? 0) + 1);
  }
  return out;
}

/**
 * How alike two merchant names are, 0 to 1: 1 for the same normalized name, 0.9 when one is part of
 * the other ("Joe's Coffee" and "Joe's Coffee Downtown"), otherwise the share of letter pairs they
 * have in common. Null when either name is missing.
 */
export function merchantSimilarity(
  a: string | null | undefined,
  b: string | null | undefined,
): number | null {
  const x = normalizeMerchant(a);
  const y = normalizeMerchant(b);
  if (!x || !y) return null;
  if (x === y) return 1;
  const xs = x.split(" ");
  const ys = y.split(" ");
  const [short, long] = xs.length <= ys.length ? [xs, ys] : [ys, xs];
  if (short.every((w) => long.includes(w))) return 0.9;
  if (x.replaceAll(" ", "") === y.replaceAll(" ", "")) return 1;
  const ax = bigrams(x);
  const by = bigrams(y);
  let common = 0;
  let total = 0;
  for (const n of ax.values()) total += n;
  for (const n of by.values()) total += n;
  for (const [g, n] of ax) common += Math.min(n, by.get(g) ?? 0);
  return total ? (2 * common) / total : 0;
}

// ---------------------------------------------------------------------------
// Scoring
// ---------------------------------------------------------------------------

/** An expense (saved or about to be) as duplicate detection sees it. */
export type DuplicateCandidate = {
  sourceId?: string;
  /** YYYY-MM-DD. */
  date: string | null;
  /** The total paid, in minor units (cents). */
  amountMinor: number;
  currency: string;
  vendor: string | null;
  /** SHA-256 of each receipt file attached. */
  receiptHashes?: string[];
};

export type DuplicateMatch = {
  sourceId: string;
  /** 0-100: how sure the match is. */
  score: number;
  /** Why it was flagged, in words ("Same amount", "2 days apart", "Similar merchant"...). */
  reasons: string[];
};

function daysBetween(a: string, b: string): number | null {
  const x = Date.parse(`${a.slice(0, 10)}T00:00:00Z`);
  const y = Date.parse(`${b.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return Math.round(Math.abs(x - y) / 86_400_000);
}

/**
 * Scores one pair. The same receipt file is always a duplicate (100). Otherwise the amounts and
 * currencies must be equal, and the dates no further apart than the sensitivity allows: the score
 * is 40 for the amount, up to 35 for the dates (all of it on the same day) and up to 25 for the
 * merchant; two clearly different merchants take 30 off. Null when it isn't a match at all.
 */
export function scoreDuplicate(
  a: DuplicateCandidate,
  b: DuplicateCandidate,
  sensitivity: DuplicateSensitivity = DEFAULT_DUPLICATE_SENSITIVITY,
): { score: number; reasons: string[] } | null {
  if (sensitivity === "off") return null;
  const rules = SENSITIVITY_RULES[sensitivity];
  const hashes = new Set((a.receiptHashes ?? []).filter(Boolean));
  if (hashes.size && (b.receiptHashes ?? []).some((h) => h && hashes.has(h)))
    return { score: 100, reasons: ["The same receipt file is attached"] };

  if (a.amountMinor <= 0 || a.amountMinor !== b.amountMinor) return null;
  if (a.currency.toUpperCase() !== b.currency.toUpperCase()) return null;
  if (!a.date || !b.date) return null;
  const days = daysBetween(a.date, b.date);
  if (days === null || days > rules.days) return null;

  const reasons = ["Same amount"];
  let score = 40;
  if (days === 0) {
    score += 35;
    reasons.push("Same date");
  } else {
    score += 35 * (1 - days / (rules.days + 1));
    reasons.push(`${days} day${days === 1 ? "" : "s"} apart`);
  }
  const similar = merchantSimilarity(a.vendor, b.vendor);
  if (similar === null) {
    score += 10;
    reasons.push("No merchant on one of them");
  } else if (similar >= 0.99) {
    score += 25;
    reasons.push("Same merchant");
  } else if (similar >= 0.6) {
    score += 25 * similar;
    reasons.push(`Similar merchant (${a.vendor?.trim()} / ${b.vendor?.trim()})`);
  } else {
    score -= 30;
    reasons.push("Different merchants");
  }
  return { score: Math.round(Math.max(0, Math.min(100, score))), reasons };
}

/** Whether a scored pair is flagged at this sensitivity. */
export function isFlagged(score: number, sensitivity: DuplicateSensitivity): boolean {
  return sensitivity !== "off" && score >= SENSITIVITY_RULES[sensitivity].minScore;
}

/** Existing expenses that `candidate` looks like a duplicate of, best match first. */
export function findDuplicatesOf(
  candidate: DuplicateCandidate,
  existing: DuplicateCandidate[],
  sensitivity: DuplicateSensitivity = DEFAULT_DUPLICATE_SENSITIVITY,
): DuplicateMatch[] {
  const out: DuplicateMatch[] = [];
  for (const e of existing) {
    if (!e.sourceId || (candidate.sourceId && e.sourceId === candidate.sourceId)) continue;
    const s = scoreDuplicate(candidate, e, sensitivity);
    if (s && isFlagged(s.score, sensitivity)) out.push({ sourceId: e.sourceId, ...s });
  }
  return out.sort((x, y) => y.score - x.score);
}

/**
 * A match at least this sure is treated as the same expense: an import skips it unless the user
 * ticks it (#338). Same amount, same merchant and at most a day apart scores 90 or more.
 */
export const HIGH_CONFIDENCE_DUPLICATE_SCORE = 90;

/** Whether a match is sure enough to skip by default. */
export function isHighConfidenceDuplicate(score: number): boolean {
  return score >= HIGH_CONFIDENCE_DUPLICATE_SCORE;
}

/**
 * Rows of one import (a CSV file) that repeat an earlier row of the same file: for each row, the
 * best flagged match among the rows before it (`index` is that row's position), or null. Rows are
 * compared within the same amount and currency, so a file of thousands of rows stays fast.
 */
export function duplicatesWithinBatch(
  rows: DuplicateCandidate[],
  sensitivity: DuplicateSensitivity = DEFAULT_DUPLICATE_SENSITIVITY,
): Array<{ index: number; score: number; reasons: string[] } | null> {
  const out: Array<{ index: number; score: number; reasons: string[] } | null> = rows.map(
    () => null,
  );
  if (sensitivity === "off") return out;
  const seen = new Map<string, number[]>();
  rows.forEach((row, i) => {
    const key = `${row.currency.toUpperCase()}|${row.amountMinor}`;
    const earlier = seen.get(key) ?? [];
    let best: { index: number; score: number; reasons: string[] } | null = null;
    for (const j of earlier) {
      const s = scoreDuplicate(row, rows[j], sensitivity);
      if (s && isFlagged(s.score, sensitivity) && (!best || s.score > best.score))
        best = { index: j, ...s };
    }
    out[i] = best;
    earlier.push(i);
    seen.set(key, earlier);
  });
  return out;
}

export type DuplicateGroup = {
  /** Sorted expense ids: what "Keep all" stores, so a reviewed group stays dismissed. */
  signature: string;
  sourceIds: string[];
  /** The best score between any two members, and the reasons for it. */
  score: number;
  reasons: string[];
};

/**
 * Groups of expenses that look like duplicates of each other (a pair, or a chain of pairs).
 * Candidates are compared within the same amount and currency (or the same receipt file), so this
 * stays fast on thousands of expenses.
 */
export function findDuplicateGroups(
  expenses: DuplicateCandidate[],
  sensitivity: DuplicateSensitivity = DEFAULT_DUPLICATE_SENSITIVITY,
): DuplicateGroup[] {
  if (sensitivity === "off") return [];
  const rows = expenses.filter((e): e is DuplicateCandidate & { sourceId: string } =>
    Boolean(e.sourceId),
  );
  const parent = new Map<string, string>(rows.map((e) => [e.sourceId, e.sourceId]));
  const find = (id: string): string => {
    let root = id;
    while (parent.get(root) !== root) root = parent.get(root)!;
    parent.set(id, root);
    return root;
  };
  const best = new Map<string, { score: number; reasons: string[] }>();
  const link = (a: DuplicateCandidate & { sourceId: string }, b: typeof a) => {
    const s = scoreDuplicate(a, b, sensitivity);
    if (!s || !isFlagged(s.score, sensitivity)) return;
    const ra = find(a.sourceId);
    const rb = find(b.sourceId);
    if (ra !== rb) parent.set(rb, ra);
    const root = find(a.sourceId);
    const prev = [best.get(ra), best.get(rb), best.get(root)].filter(Boolean) as Array<{
      score: number;
      reasons: string[];
    }>;
    const top = [s, ...prev].sort((x, y) => y.score - x.score)[0];
    best.set(root, top);
  };
  const buckets = new Map<string, Array<DuplicateCandidate & { sourceId: string }>>();
  for (const e of rows) {
    const key = `${e.currency.toUpperCase()}|${e.amountMinor}`;
    const list = buckets.get(key) ?? [];
    list.push(e);
    buckets.set(key, list);
  }
  for (const list of buckets.values()) {
    if (list.length < 2) continue;
    list.sort((x, y) => String(x.date).localeCompare(String(y.date)));
    for (let i = 0; i < list.length; i++)
      for (let j = i + 1; j < list.length; j++) {
        const days = daysBetween(String(list[j].date), String(list[i].date));
        if (days !== null && days > MAX_DUPLICATE_DAYS) break;
        link(list[i], list[j]);
      }
  }
  // The same receipt file, whatever the amounts say.
  const byHash = new Map<string, Array<DuplicateCandidate & { sourceId: string }>>();
  for (const e of rows)
    for (const h of new Set(e.receiptHashes ?? [])) {
      if (!h) continue;
      const list = byHash.get(h) ?? [];
      list.push(e);
      byHash.set(h, list);
    }
  for (const list of byHash.values()) for (let i = 1; i < list.length; i++) link(list[0], list[i]);

  const members = new Map<string, string[]>();
  for (const e of rows) {
    const root = find(e.sourceId);
    const list = members.get(root) ?? [];
    list.push(e.sourceId);
    members.set(root, list);
  }
  const groups: DuplicateGroup[] = [];
  for (const [root, ids] of members) {
    if (ids.length < 2) continue;
    const sorted = [...ids].sort();
    const top = best.get(root) ?? { score: 0, reasons: [] };
    groups.push({ signature: sorted.join(","), sourceIds: sorted, ...top });
  }
  return groups;
}

/** "This looks like the $42.50 Acme expense from Mar 3": the warning before saving. */
export function duplicateHeadline(
  existing: { vendor?: string | null; date?: string | null; amountMinor: number; currency: string },
  format: { money: (amount: number, currency: string) => string; date: (iso: string) => string },
): string {
  const amount = format.money(fromMinor(existing.amountMinor), existing.currency);
  const vendor = existing.vendor?.trim();
  const date = existing.date ? ` from ${format.date(existing.date)}` : "";
  return `This looks like the ${amount}${vendor ? ` ${vendor}` : ""} expense${date}.`;
}
