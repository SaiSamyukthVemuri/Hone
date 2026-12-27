import type { Submissions } from "@/lib/billing/visit-payments-core";

const KEEP_MS = 12 * 60 * 60 * 1000;
const keyFor = (appointmentId: string) => `hone:checkout-unsettled:${appointmentId}`;
type Kept = { at: number; subs: Submissions };
const memory = new Map<string, Kept>();

function parseKept(raw: string | null): Kept | null {
  const kept: unknown = raw ? JSON.parse(raw) : null;
  if (typeof kept !== "object" || kept === null) return null;
  const { at, subs } = kept as { at?: unknown; subs?: unknown };
  if (typeof at !== "number" || typeof subs !== "object" || subs === null) return null;
  return { at, subs: Object.fromEntries(Object.entries(subs).filter((e): e is [string, string] => typeof e[1] === "string")) };
}

// Constraint: a reopened checkout reuses the id of an unanswered payment, or it is taken twice.
export function readUnsettled(appointmentId: string): Submissions {
  let kept = memory.get(appointmentId) ?? null;
  try {
    kept ??= parseKept(window.sessionStorage.getItem(keyFor(appointmentId)));
  } catch {
  }
  return kept && Date.now() - kept.at < KEEP_MS ? kept.subs : {};
}

export function keepUnsettled(appointmentId: string, subs: Submissions): void {
  const kept: Kept = { at: Date.now(), subs };
  try {
    if (Object.keys(subs).length === 0) window.sessionStorage.removeItem(keyFor(appointmentId));
    else window.sessionStorage.setItem(keyFor(appointmentId), JSON.stringify(kept));
    memory.delete(appointmentId);
  } catch {
    memory.set(appointmentId, kept);
  }
}

// Security: free text typed by the owner is never written to the browser, only a mark that tells two texts apart.
export function textMark(text: string): string {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return `${text.length}.${(hash >>> 0).toString(36)}`;
}
