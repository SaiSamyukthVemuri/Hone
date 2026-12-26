export const CONSENT_COOKIE = "hone_privacy";
export const CONSENT_VERSION = 1;
export const CONSENT_DAYS = 180;

export type Purpose = "analytics" | "marketing";
export type Choice = ReadonlySet<Purpose>;

const PURPOSES: ReadonlySet<string> = new Set<Purpose>(["analytics", "marketing"]);
const DAY_MS = 86_400_000;
const NONE = "none";
const SHAPE = /^(\d{1,4})\.(\d{1,6})\.([a-z]+(?:-[a-z]+)*)$/;

// Constraint: null means there is no valid answer, which is asked again and counts as no.
export function parseChoice(raw: string | null | undefined, now: Date): Choice | null {
  const m = SHAPE.exec(raw ?? "");
  if (!m || Number(m[1]) !== CONSENT_VERSION) return null;
  const age = Math.floor(now.getTime() / DAY_MS) - Number(m[2]);
  if (!(age >= -1 && age < CONSENT_DAYS)) return null;
  const words = m[3] === NONE ? [] : m[3]!.split("-");
  return words.every((w) => PURPOSES.has(w)) ? new Set(words as Purpose[]) : null;
}

export function encodeChoice(purposes: Iterable<Purpose>, now: Date): string {
  const words = [...new Set(purposes)].sort();
  return `${CONSENT_VERSION}.${Math.floor(now.getTime() / DAY_MS)}.${words.join("-") || NONE}`;
}

// Security: a second cookie of the same name can come from another host, so all copies must agree.
export function choiceFromCookies(header: string | null | undefined, now: Date): Choice | null {
  const values = (header ?? "").split(";").map((c) => c.trim()).filter((c) => c.startsWith(`${CONSENT_COOKIE}=`)).map((c) => c.slice(CONSENT_COOKIE.length + 1));
  const first = values[0];
  return first !== undefined && values.every((v) => v === first) ? parseChoice(first, now) : null;
}

export function mayRun(purpose: Purpose, from: { cookies: string | null | undefined; gpc: boolean; now?: Date }): boolean {
  return !from.gpc && (choiceFromCookies(from.cookies, from.now ?? new Date())?.has(purpose) ?? false);
}
