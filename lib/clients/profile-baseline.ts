import { parsePreferredName } from "@/lib/clients/identity";

export const PROFILE_KEYS = [
  "name",
  "preferred_name",
  "pronouns",
  "date_of_birth",
  "phone",
  "email",
  "address",
  "fitzpatrick_type",
  "allergies",
  "emergency_contact_name",
  "emergency_contact_phone",
] as const;
export type ProfileKey = (typeof PROFILE_KEYS)[number];

export type BaselineValue = string | number | null;
export type ProfileBaseline = Record<ProfileKey, BaselineValue>;

export const STALE_FORM_ERROR =
  "This page is out of date. Reload it and make your change again; nothing was saved.";
export const CHANGED_BY_SOMEONE_ELSE_ERROR =
  "Someone else changed this client after you opened this page. Nothing was saved. Review the changes below.";
export const NOT_SAVED_ERROR = "Not saved. Reload the page and try again.";
export const CLEAR_PREFERRED_ERROR =
  "To remove the preferred name, press Remove preferred name. Otherwise type a name.";

export const PROFILE_FIELD_LABELS: Record<ProfileKey, string> = {
  name: "Name",
  preferred_name: "Preferred name",
  pronouns: "Pronouns",
  date_of_birth: "Date of birth",
  phone: "Phone",
  email: "Email",
  address: "Address",
  fitzpatrick_type: "Fitzpatrick type",
  allergies: "Allergies",
  emergency_contact_name: "Emergency contact name",
  emergency_contact_phone: "Emergency contact phone",
};

export function baselineFromRow(row: Record<string, unknown>): ProfileBaseline {
  const out: Partial<ProfileBaseline> = {};
  for (const key of PROFILE_KEYS) {
    const v = row[key];
    out[key] = typeof v === "string" || typeof v === "number" ? v : null;
  }
  return out as ProfileBaseline;
}

export const MAX_BASELINE_CHARS = 4_000_000;

export function parseBaseline(raw: unknown): ProfileBaseline | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > MAX_BASELINE_CHARS) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const rec = value as Record<string, unknown>;
  const out: Partial<ProfileBaseline> = {};
  for (const key of PROFILE_KEYS) {
    if (!(key in rec)) return null;
    const v = rec[key];
    if (v !== null && typeof v !== "string" && typeof v !== "number") return null;
    out[key] = v;
  }
  return out as ProfileBaseline;
}

function trimmedOrNull(value: string | null): string | null {
  if (value === null) return null;
  const t = value.trim();
  return t.length === 0 ? null : t;
}

function intOrNull(value: string | number | null): number | null {
  if (value === null) return null;
  const n = typeof value === "number" ? value : value.trim() === "" ? NaN : parseInt(value, 10);
  return Number.isFinite(n) ? n : null;
}

function normalizeStored(key: ProfileKey, raw: BaselineValue): string | number | null {
  if (key === "fitzpatrick_type") return intOrNull(raw);
  if (key === "preferred_name") {
    const parsed = parsePreferredName(raw === null ? null : String(raw));
    return parsed.ok ? parsed.value : trimmedOrNull(raw === null ? null : String(raw));
  }
  return trimmedOrNull(raw === null ? null : String(raw));
}

export const IDENTITY_KEYS = ["name", "phone", "date_of_birth"] as const satisfies readonly ProfileKey[];

export type ProfilePlan =
  | {
      ok: true;
      patch: Partial<Record<ProfileKey, string | number | null>>;
      conditions: Array<{ key: ProfileKey; value: BaselineValue; guard?: boolean }>;
    }
  | { ok: false; error: string };

export function planProfileUpdate(formData: FormData, baseline: ProfileBaseline): ProfilePlan {
  const patch: Partial<Record<ProfileKey, string | number | null>> = {};
  const conditions: Array<{ key: ProfileKey; value: BaselineValue; guard?: boolean }> = [];

  for (const key of PROFILE_KEYS) {
    if (!formData.has(key)) continue;
    const raw = formData.get(key);
    let submitted: string | number | null;
    if (key === "name") {
      submitted = typeof raw === "string" ? trimmedOrNull(raw) : null;
      if (!submitted) return { ok: false, error: "Name is required." };
    } else if (key === "preferred_name") {
      const parsed = parsePreferredName(raw);
      if (!parsed.ok) return { ok: false, error: parsed.error };
      submitted = parsed.value;
    } else if (key === "fitzpatrick_type") {
      submitted = typeof raw === "string" ? intOrNull(raw) : null;
    } else {
      submitted = typeof raw === "string" ? trimmedOrNull(raw) : null;
    }

    const before = normalizeStored(key, baseline[key]);
    if (submitted === before) continue;

    if (key === "preferred_name" && submitted === null && before !== null && formData.get("clear_preferred_name") !== "yes") {
      return { ok: false, error: CLEAR_PREFERRED_ERROR };
    }
    patch[key] = submitted;
    conditions.push({ key, value: baseline[key] });
  }
  if (IDENTITY_KEYS.some((k) => k in patch)) {
    for (const key of IDENTITY_KEYS) {
      if (!(key in patch)) conditions.push({ key, value: baseline[key], guard: true });
    }
  }
  return { ok: true, patch, conditions };
}

export type ProfileConflict = {
  key: ProfileKey;
  label: string;
  current: string;
  yours: string;
  guard?: boolean;
};

function asFormString(value: BaselineValue | undefined): string {
  return value === null || value === undefined ? "" : String(value);
}

export function describeConflicts(
  plan: Extract<ProfilePlan, { ok: true }>,
  stored: Record<string, unknown>,
): ProfileConflict[] {
  const conflicts: ProfileConflict[] = [];
  for (const { key, value, guard } of plan.conditions) {
    const now = stored[key];
    const nowValue: BaselineValue = typeof now === "string" || typeof now === "number" ? now : null;
    if (nowValue === value) continue;
    conflicts.push({
      key,
      label: PROFILE_FIELD_LABELS[key],
      current: asFormString(nowValue),
      ...(guard ? { guard: true } : {}),
      yours: guard ? asFormString(value) : asFormString(plan.patch[key] ?? null),
    });
  }
  return conflicts;
}

export const CONFLICT_FULL_CHARS = 300;
export const CONFLICT_CONTEXT_CHARS = 80;
export const CONFLICT_REGION_MAX_CHARS = 600;

export type ConflictSide = {
  text: string;
  clipped: boolean;
  regionTruncated: boolean;
  full: string;
  diffStart: number;
  diffEnd: number;
};

export type ConflictSideName = "current" | "yours";

export type ConflictPreview = {
  current: ConflictSide;
  yours: ConflictSide;
  whitespaceOnly: boolean;
  moreChanges: boolean;
};

export const CONFLICT_MORE_CHANGES_NOTE = "More changes below the highlighted part.";

export const CONFLICT_SCROLL_PAD_PX = 24;
export function scrollTopForMark(markOffsetTop: number): number {
  return Math.max(0, markOffsetTop - CONFLICT_SCROLL_PAD_PX);
}

const ANCHOR_POINTS = 32;

export const CONFLICT_RESYNC_WINDOW_POINTS = 4_000;

function firstRunEnd(a: string[], b: string[], prefix: number, suffix: number): { a: number; b: number; more: boolean } {
  const aEnd = a.length - suffix;
  const bEnd = b.length - suffix;
  const aLimit = Math.min(a.length, prefix + CONFLICT_RESYNC_WINDOW_POINTS + ANCHOR_POINTS);
  const bLimit = Math.min(b.length, prefix + CONFLICT_RESYNC_WINDOW_POINTS + ANCHOR_POINTS);
  const bWindow = b.slice(prefix, bLimit).join("");
  for (let i = prefix; i + ANCHOR_POINTS <= aLimit; i += 1) {
    const at = bWindow.indexOf(a.slice(i, i + ANCHOR_POINTS).join(""));
    if (at >= 0) {
      const j = prefix + Array.from(bWindow.slice(0, at)).length;
      return { a: i, b: j, more: a.slice(i).join("") !== b.slice(j).join("") };
    }
  }
  const windowEnd = prefix + CONFLICT_RESYNC_WINDOW_POINTS;
  if (aEnd <= windowEnd && bEnd <= windowEnd) return { a: aEnd, b: bEnd, more: false };
  return { a: Math.min(aEnd, windowEnd), b: Math.min(bEnd, windowEnd), more: true };
}

export const CONFLICT_WHITESPACE_ONLY_NOTE = "These differ only in spaces or line breaks.";

export const CONFLICT_REGION_TRUNCATED_NOTE =
  "The changes are longer than this preview. Open the full text before choosing.";

function clipRegion(points: string[], full: string, prefix: number, suffix: number, runEnd: number): ConflictSide {
  const diffStart = points.slice(0, prefix).join("").length;
  const diffEnd = points.slice(0, runEnd).join("").length;
  const start = Math.max(0, prefix - CONFLICT_CONTEXT_CHARS);
  const end = Math.min(points.length, points.length - suffix + CONFLICT_CONTEXT_CHARS);
  let body = points.slice(start, end);
  let tail = end < points.length;
  let regionTruncated = false;
  if (body.length > CONFLICT_REGION_MAX_CHARS) {
    body = body.slice(0, CONFLICT_REGION_MAX_CHARS);
    tail = true;
    regionTruncated = true;
  }
  return { text: `${start > 0 ? "…" : ""}${body.join("")}${tail ? "…" : ""}`, clipped: true, regionTruncated, full, diffStart, diffEnd };
}

export function conflictPreview(current: string, yours: string): ConflictPreview {
  const whole = (v: string): ConflictSide => ({ text: v === "" ? "(empty)" : v, clipped: false, regionTruncated: false, full: v, diffStart: 0, diffEnd: 0 });
  const norm = (v: string) => v.replace(/\s+/g, " ").trim();
  const whitespaceOnly = current !== yours && norm(current) === norm(yours);
  const a = Array.from(current);
  const b = Array.from(yours);
  if (a.length <= CONFLICT_FULL_CHARS && b.length <= CONFLICT_FULL_CHARS) return { current: whole(current), yours: whole(yours), whitespaceOnly, moreChanges: false };
  const max = Math.min(a.length, b.length);
  let prefix = 0;
  while (prefix < max && a[prefix] === b[prefix]) prefix += 1;
  let suffix = 0;
  while (suffix < max - prefix && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix += 1;
  const run = firstRunEnd(a, b, prefix, suffix);
  const side = (points: string[], full: string, runEnd: number): ConflictSide =>
    full === "" || points.length <= CONFLICT_FULL_CHARS ? whole(full) : clipRegion(points, full, prefix, suffix, runEnd);
  return { current: side(a, current, run.a), yours: side(b, yours, run.b), whitespaceOnly, moreChanges: run.more };
}

const previewCache = new WeakMap<object, { current: string; yours: string; preview: ConflictPreview }>();

export function previewFor(conflict: Pick<ProfileConflict, "current" | "yours">): ConflictPreview {
  const hit = previewCache.get(conflict);
  if (hit && hit.current === conflict.current && hit.yours === conflict.yours) return hit.preview;
  const preview = conflictPreview(conflict.current, conflict.yours);
  previewCache.set(conflict, { current: conflict.current, yours: conflict.yours, preview });
  return preview;
}

export function sidesToOpen(conflict: Pick<ProfileConflict, "current" | "yours">): ConflictSideName[] {
  const p = previewFor(conflict);
  if (!p.current.regionTruncated && !p.yours.regionTruncated) return [];
  const out: ConflictSideName[] = [];
  if (p.current.clipped) out.push("current");
  if (p.yours.clipped) out.push("yours");
  return out;
}

export function needsFullTextOpen(conflict: Pick<ProfileConflict, "current" | "yours">): boolean {
  return sidesToOpen(conflict).length > 0;
}

export const conflictOpenedKey = (key: string, side: ConflictSideName) => `${key}:${side}`;

export function applyMineAllowed(
  conflicts: ReadonlyArray<Pick<ProfileConflict, "key" | "current" | "yours">>,
  opened: ReadonlySet<string>,
): boolean {
  return conflicts.every((c) => sidesToOpen(c).every((side) => opened.has(conflictOpenedKey(c.key, side))));
}

export function adoptCurrent(baseline: ProfileBaseline, conflicts: ReadonlyArray<ProfileConflict>): ProfileBaseline {
  const next = { ...baseline };
  for (const c of conflicts) {
    next[c.key] = c.key === "fitzpatrick_type" ? intOrNull(c.current) : c.current === "" ? null : c.current;
  }
  return next;
}
