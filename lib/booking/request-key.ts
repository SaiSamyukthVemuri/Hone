export const REQUEST_KEY_BYTES = 16;

export const REQUEST_KEY_PATTERN = /^[0-9a-f]{32}$/;

export const REQUEST_KEY_SQL_PATTERN = "^[0-9a-f]{32}$";

export const REQUEST_KEY_REPLAY_WINDOW_HOURS = 24;

export function isRequestKey(value: unknown): value is string {
  return typeof value === "string" && REQUEST_KEY_PATTERN.test(value);
}

export function parseRequestKey(value: unknown): string | null {
  return isRequestKey(value) ? value : null;
}

export function mintRequestKey(): string {
  const bytes = new Uint8Array(REQUEST_KEY_BYTES);
  globalThis.crypto.getRandomValues(bytes);
  let out = "";
  for (const b of bytes) out += b.toString(16).padStart(2, "0");
  return out;
}
