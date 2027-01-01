export function isEmptyish(v: unknown): boolean {
  return v === null || v === false || v === 0 || v === "" || (Array.isArray(v) && v.length === 0) || (typeof v === "object" && v !== null && !Array.isArray(v) && Object.keys(v as object).length === 0);
}
export const STATUS_REFUSALS = new Set(["not_authorized", "owner_only", "not_owner", "not_member", "forbidden", "not_found", "studio_not_found", "no_invitation", "refused"]);
const DENIAL_KEYS = new Set(["ok", "code", "status", "result", "error", "message", "choose_studio"]);
const DENIAL_VOCAB = new Set([...STATUS_REFUSALS, "invalid_item"]);
const isDenialWord = (v: unknown) => typeof v === "string" && DENIAL_VOCAB.has(v);
function isOkFalseDenial(o: Record<string, unknown>): boolean {
  return Object.entries(o).every(([k, v]) => (k === "ok" || k === "choose_studio" ? v === false || v === null : DENIAL_KEYS.has(k) ? v === null || isDenialWord(v) : isEmptyish(v)));
}
function isStatusDenial(o: Record<string, unknown>, word: string): boolean {
  let seen = false;
  for (const v of Object.values(o)) {
    if (!seen && v === word) { seen = true; continue; }
    if (!isEmptyish(v)) return false;
  }
  return seen;
}
export function shapeOf(rows: { j?: unknown }[], isVoid: boolean): string {
  if (isVoid) return "void";
  if (rows.length === 0) return "empty";
  if (rows.length > 1) return "data";
  const v = rows[0].j;
  if (typeof v === "string") return STATUS_REFUSALS.has(v) ? `status:${v}` : v === "" ? "emptyish" : `status-other:${v}`;
  if (isEmptyish(v)) return v === null ? "null" : v === false ? "false" : "emptyish";
  if (typeof v === "object" && v !== null && !Array.isArray(v)) {
    const o = v as Record<string, unknown>;
    if (o.ok === false) return isOkFalseDenial(o) ? "json-ok-false" : "data";
    const first = ["status", "result", "outcome"].map((k) => o[k]).find((x) => typeof x === "string");
    if (typeof first === "string") {
      if (STATUS_REFUSALS.has(first)) return isStatusDenial(o, first) ? `status:${first}` : "data";
      if (isStatusDenial(o, first)) return `status-other:${first}`;
    }
    if (Object.values(o).every(isEmptyish)) return "record-all-empty";
  }
  return "data";
}
export const REFUSAL_KINDS = new Set(["empty", "null", "false", "emptyish", "void", "json-ok-false", "record-all-empty", ...[...STATUS_REFUSALS].map((x) => `status:${x}`)]);
export const refused = (o: { kind: string }) => o.kind.startsWith("error:") || REFUSAL_KINDS.has(o.kind);
export function vacuityPlan(empty: string[], pinned: string[], fresh: boolean): { unpinnedEmpty: string[]; staticTargets: string[]; populatedButPinned: string[]; exactMismatch: boolean } {
  const pin = new Set(pinned);
  const emptySet = new Set(empty);
  return {
    unpinnedEmpty: empty.filter((t) => !pin.has(t)).sort(),
    staticTargets: [...new Set([...empty, ...pinned])].sort(),
    populatedButPinned: pinned.filter((t) => !emptySet.has(t)).sort(),
    exactMismatch: fresh && (empty.length !== pinned.length || empty.some((t) => !pin.has(t))),
  };
}
