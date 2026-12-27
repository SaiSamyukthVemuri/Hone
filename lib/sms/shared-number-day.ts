type Env = Record<string, string | undefined>;

export const SHARED_NUMBER_HOLD_ENV = "HONE_SMS_SHARED_NUMBER_HOLD_UNTIL";

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function sharedNumberHoldDay(env: Env = process.env): string | null {
  const raw = env[SHARED_NUMBER_HOLD_ENV]?.trim() ?? "";
  if (!DAY.test(raw)) return null;
  const at = new Date(`${raw}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === raw ? raw : null;
}

// Security: no day, or an unreadable one, keeps the hold on. The day starts at midnight Pacific.
export function sharedNumberHoldOn(env: Env = process.env, now: Date = new Date()): boolean {
  const day = sharedNumberHoldDay(env);
  return day === null || now.getTime() < Date.parse(`${day}T08:00:00Z`);
}
