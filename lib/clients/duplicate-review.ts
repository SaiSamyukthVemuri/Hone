import type { StoredDismissal } from "@/lib/dashboard/attention-dismissal";
import { firstVisitMatchFor } from "@/lib/clients/first-visit-match";
import { clientDisplayName } from "@/lib/clients/identity";
import { normalizeName } from "@/lib/import/quick-import";
import { maskReceiptEmail } from "@/lib/payments/payment-summary-presenter";
import { isAppointmentUuid } from "@/lib/sessions/session-start-refusal";

export type ReviewClient = {
  id: string;
  name: string;
  preferred_name?: string | null;
  phone: string | null;
  sms_phone: string | null;
  email: string | null;
  date_of_birth: string | null;
  created_at: string;
  pending_email?: string | null;
  first_visit_isolated_at?: string | null;
  first_visit_match_client_id?: string | null;
  first_visit_linked_client_id?: string | null;
};

const SIGNALS = ["phone", "name", "dob", "email"] as const;
export type Signal = (typeof SIGNALS)[number];
export type Match = "same" | "different" | "unknown";
export type PairKind = "likely" | "possible" | "family";
export type DuplicatePair = { a: ReviewClient; b: ReviewClient; signals: Signal[]; dob: Match; kind: PairKind };
export type SharedNumber = { lastFour: string; clients: ReviewClient[] };

// Constraint: more people than this on one number is a placeholder or a studio line, so pairs of them are noise.
export const SHARED_NUMBER_LIMIT = 6;

const compare = (a: string | null, b: string | null): Match => (!a || !b ? "unknown" : a === b ? "same" : "different");

const isMatch = (has: (s: Signal) => boolean): boolean => has("phone") || has("email") || (has("name") && has("dob"));
const bookedWithEmailOf = (c: ReviewClient): string | null => {
  const match = firstVisitMatchFor(c);
  return match && !match.linked ? match.clientId : null;
};

export function describePair(x: ReviewClient, y: ReviewClient): DuplicatePair | null {
  const [a, b] = x.id < y.id ? [x, y] : [y, x];
  const name = compare(normalizeName(a.name), normalizeName(b.name)) === "same";
  const dob = compare(a.date_of_birth, b.date_of_birth);
  const found: Record<Signal, boolean> = {
    phone: compare(a.sms_phone, b.sms_phone) === "same",
    name,
    dob: dob === "same",
    email: bookedWithEmailOf(a) === b.id || bookedWithEmailOf(b) === a.id,
  };
  if (a.id === b.id || !isMatch((s) => found[s])) return null;
  const signals = SIGNALS.filter((s) => found[s]);
  const kind = name && dob !== "different" ? "likely" : name || dob === "same" ? "possible" : "family";
  return { a, b, signals, dob, kind };
}

function groupBy(clients: readonly ReviewClient[], keyOf: (c: ReviewClient) => string | null): Map<string, ReviewClient[]> {
  const groups = new Map<string, ReviewClient[]>();
  for (const c of clients) {
    const key = keyOf(c);
    if (key === null) continue;
    const group = groups.get(key);
    if (group) group.push(c);
    else groups.set(key, [c]);
  }
  return groups;
}

const ORDER: Record<PairKind, number> = { likely: 0, possible: 1, family: 2 };
const newest = (p: DuplicatePair) => (p.a.created_at > p.b.created_at ? p.a.created_at : p.b.created_at);

export function findDuplicatePairs(clients: readonly ReviewClient[]): { pairs: DuplicatePair[]; sharedNumbers: SharedNumber[] } {
  const byPhone = groupBy(clients, (c) => c.sms_phone);
  const nameWith = (c: ReviewClient, other: string | null) => {
    const name = normalizeName(c.name);
    return name && other ? `${name}\n${other}` : null;
  };
  const byId = new Map(clients.map((c) => [c.id, c]));
  const groups = [
    ...clients.flatMap((c) => {
      const owner = byId.get(bookedWithEmailOf(c) ?? "");
      return owner ? [[c, owner]] : [];
    }),
    ...[...byPhone.values()].filter((g) => g.length <= SHARED_NUMBER_LIMIT),
    ...groupBy(clients, (c) => nameWith(c, c.sms_phone)).values(),
    ...groupBy(clients, (c) => nameWith(c, c.date_of_birth)).values(),
  ];
  const found = new Map<string, DuplicatePair>();
  for (const group of groups) {
    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) {
        const pair = describePair(group[i]!, group[j]!);
        if (pair) found.set(pairKey(pair.a.id, pair.b.id), pair);
      }
    }
  }
  return {
    pairs: [...found.values()].sort((p, q) => ORDER[p.kind] - ORDER[q.kind] || newest(q).localeCompare(newest(p)) || p.a.id.localeCompare(q.a.id) || p.b.id.localeCompare(q.b.id)),
    sharedNumbers: [...byPhone].filter(([, g]) => g.length > SHARED_NUMBER_LIMIT).map(([phone, group]) => ({ lastFour: phone.slice(-4), clients: group })),
  };
}

const KEY_PREFIX = "duplicate:";
export function pairKey(x: string, y: string): string {
  return `${KEY_PREFIX}${x < y ? `${x}:${y}` : `${y}:${x}`}`;
}
export function isPair(x: unknown, y: unknown): boolean {
  return isAppointmentUuid(x) && isAppointmentUuid(y) && x !== y;
}

export const evidenceToken = (signals: readonly Signal[]): string => signals.join(".");
export const isEvidenceToken = (v: unknown): v is string => {
  if (typeof v !== "string") return false;
  const parts = v.split(".");
  return isMatch((s) => parts.includes(s)) && evidenceToken(SIGNALS.filter((s) => parts.includes(s))) === v;
};
export const coveredBy = (signals: readonly Signal[], token: string): boolean => {
  const seen = token.split(".");
  return signals.every((s) => seen.includes(s));
};

export function splitKeptSeparate(
  pairs: readonly DuplicatePair[],
  stored: ReadonlyArray<StoredDismissal>,
): { review: DuplicatePair[]; separate: DuplicatePair[] } {
  const tokens = new Map(stored.filter((d) => d.itemKey.startsWith(KEY_PREFIX)).map((d) => [d.itemKey, d.instanceToken]));
  const review: DuplicatePair[] = [];
  const separate: DuplicatePair[] = [];
  for (const pair of pairs) {
    const token = tokens.get(pairKey(pair.a.id, pair.b.id));
    (token !== undefined && coveredBy(pair.signals, token) ? separate : review).push(pair);
  }
  return { review, separate };
}

export const PAIR_LABEL: Record<PairKind, string> = { likely: "Likely the same person", possible: "Could be the same person", family: "Often family" };

export function pairLine({ a, b, signals, dob }: DuplicatePair): string {
  const sameName = signals.includes("name");
  const shownSame = normalizeName(clientDisplayName(a)) === normalizeName(clientDisplayName(b));
  const preferred = sameName === shownSame ? "" : sameName ? " They go by different preferred names." : " They are shown with the same preferred name.";
  return evidenceLine(signals, dob) + preferred;
}

function evidenceLine(signals: readonly Signal[], dob: Match): string {
  const has = (s: Signal) => signals.includes(s);
  const same = [has("name") ? "name" : "", has("phone") ? "phone" : "", has("dob") ? "date of birth" : ""].filter(Boolean);
  const different = [has("name") ? "" : "names", dob === "different" ? "dates of birth" : ""].filter(Boolean);
  const listed = same.length > 1 ? `${same.slice(0, -1).join(", ")} and ${same.at(-1)}` : same[0];
  const but = different.join(" and ");
  return [
    has("email") ? "One booked a first visit with the other's email." : "",
    !listed ? `Different ${but}.` : but ? `Same ${listed}, but different ${but}.` : `Same ${listed}.`,
    has("dob") && !has("name") ? "This can be twins." : "",
  ].filter(Boolean).join(" ");
}

export type ArchiveBlock = "Could not check visits" | "Has a visit booked" | "Has the visit history" | "Has past visits" | "Has the only email";
type Visits = ReadonlyMap<string, string> | null;

export function archiveAdvice({ a, b }: DuplicatePair, lastVisits: Visits, nextVisits: Visits): [ArchiveBlock | null, ArchiveBlock | null] {
  const block = (c: ReviewClient, other: ReviewClient): ArchiveBlock | null => {
    if (nextVisits?.has(c.id)) return "Has a visit booked";
    if (nextVisits === null || lastVisits === null) return "Could not check visits";
    if (lastVisits.has(c.id) && !lastVisits.has(other.id)) return "Has the visit history";
    if (lastVisits.has(c.id) && nextVisits.has(other.id)) return "Has past visits";
    return c.email?.trim() && !other.email?.trim() ? "Has the only email" : null;
  };
  return [block(a, b), block(b, a)];
}

export type DetailRow = { label: string; values: [string, string]; match: Match | null };

const lastFour = (phone: string) => `Ends in ${phone.replace(/\D/g, "").slice(-4)}`;

// Security: only these masked words leave the server. Full phone, email, birthday and stored name stay behind.
export function maskedRows({ a, b, dob }: DuplicatePair): DetailRow[] {
  const phoneOf = (c: ReviewClient) => (!c.phone?.trim() ? "None saved" : /\d{4}/.test(c.phone.replace(/\D/g, "")) ? lastFour(c.phone) : "Saved");
  const emailOf = (c: ReviewClient) => {
    if (c.email?.trim()) return maskReceiptEmail(c.email) || "Saved";
    return c.pending_email?.trim() ? `Booked with ${maskReceiptEmail(c.pending_email) || "an email"}` : "None saved";
  };
  const bornOf = (c: ReviewClient) => (c.date_of_birth ? `Born ${c.date_of_birth.slice(0, 4)}` : "None saved");
  const email = (c: ReviewClient) => (c.email?.trim() || c.pending_email?.trim() || "").toLowerCase() || null;
  return [
    { label: "Phone", values: [phoneOf(a), phoneOf(b)], match: compare(a.sms_phone, b.sms_phone) },
    { label: "Date of birth", values: [bornOf(a), bornOf(b)], match: dob },
    { label: "Email", values: [emailOf(a), emailOf(b)], match: compare(email(a), email(b)) },
  ];
}

export const DUPLICATES_PATH = "/clients/duplicates";
export type DuplicateShow = "review" | "separate";
export type DuplicateParams = { show: DuplicateShow; page: number };

export function parseDuplicateParams(raw: Record<string, string | string[] | undefined>): DuplicateParams {
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const page = Number(one(raw.page));
  return { show: one(raw.show) === "separate" ? "separate" : "review", page: Number.isSafeInteger(page) && page > 0 ? page : 1 };
}

export function duplicatesHref(show: DuplicateShow = "review", page = 1): string {
  const q = new URLSearchParams({ ...(show === "separate" ? { show } : {}), ...(page > 1 ? { page: String(page) } : {}) }).toString();
  return q ? `${DUPLICATES_PATH}?${q}` : DUPLICATES_PATH;
}
