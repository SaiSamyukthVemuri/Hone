export type ReplyContact =
  | { kind: "entry"; email: string | null; phone: string | null }
  | { kind: "gone" };

export type ReplyContactMap = { kind: "unknown" } | { kind: "ok"; byEntry: ReadonlyMap<string, ReplyContact> };

const clean = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);

export function contactsFromRows(entryIds: readonly string[], rows: ReadonlyArray<Record<string, unknown>>): ReplyContactMap {
  const found = new Map<string, ReplyContact>();
  for (const r of rows) {
    if (typeof r.id !== "string") continue;
    found.set(r.id, { kind: "entry", email: clean(r.email), phone: clean(r.phone) });
  }
  const byEntry = new Map<string, ReplyContact>();
  for (const id of entryIds) byEntry.set(id, found.get(id) ?? { kind: "gone" });
  return { kind: "ok", byEntry };
}

export function mailtoHref(email: string): string {
  return `mailto:${encodeURIComponent(email).replace(/%40/g, "@")}`;
}

export function telHref(phone: string): string | null {
  const digits = phone.replace(/[^\d+]/g, "").replace(/(?!^)\+/g, "");
  return /\d/.test(digits) ? `tel:${digits}` : null;
}

export function formatPhoneForDisplay(phone: string): string {
  const raw = phone.trim();
  if (/[^\d\s().+-]/.test(raw)) return raw;
  const digits = raw.replace(/\D/g, "");
  const plus = raw.startsWith("+");
  if (digits.length === 10 && !plus) return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
  if (digits.length === 11 && digits[0] === "1") return `+1 (${digits.slice(1, 4)}) ${digits.slice(4, 7)}-${digits.slice(7)}`;
  return raw;
}
