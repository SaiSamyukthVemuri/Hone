import { containsWebhookSecret } from "@/lib/logging/webhook-secret";
import { replaceDecodedMatches, type Detector } from "@/lib/logging/encoded-match";

const RECORD_ID_PLACEHOLDER = "[id]";
const REDACTED = "[Redacted]";
const MAX_DEPTH = 8;

const RECORD_ID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
function replaceEncodedAware(text: string, detectors: readonly Detector[]): string {
  return text
    .split(/(\s+)/)
    .map((token) => {
      if (!token.includes("%")) {
        return detectors.reduce((t, { re, placeholder }) => t.replace(re, placeholder), token);
      }
      return replaceDecodedMatches(token, detectors) ?? REDACTED;
    })
    .join("");
}

const RECORD_ID_DETECTORS: readonly Detector[] = [{ re: RECORD_ID_RE, placeholder: RECORD_ID_PLACEHOLDER }];

function scrubText(text: string): string {
  if (containsWebhookSecret(text)) return REDACTED;
  return replaceEncodedAware(text, RECORD_ID_DETECTORS);
}

function scrubKey(key: string, taken: Record<string, unknown>): string {
  const base = scrubText(key);
  if (!Object.hasOwn(taken, base)) return base;
  let n = 2;
  while (Object.hasOwn(taken, `${base}#${n}`)) n += 1;
  return `${base}#${n}`;
}

function scrubValue(value: unknown, seen: WeakSet<object>, depth: number): unknown {
  if (typeof value === "string") return scrubText(value);
  if (value === null || typeof value !== "object") return value;
  if (depth > MAX_DEPTH || seen.has(value)) return REDACTED;
  seen.add(value);

  if (value instanceof Error) {
    const copy = new Error(scrubText(value.message));
    copy.name = scrubText(value.name);
    copy.stack = typeof value.stack === "string" ? scrubText(value.stack) : undefined;
    const extra = Object.entries(value).filter(([k]) => k !== "message" && k !== "stack" && k !== "name");
    for (const [k, v] of extra) {
      (copy as unknown as Record<string, unknown>)[scrubKey(k, copy as unknown as Record<string, unknown>)] =
        containsWebhookSecret(k) ? REDACTED : scrubValue(v, seen, depth + 1);
    }
    return copy;
  }

  if (Array.isArray(value)) return value.map((v) => scrubValue(v, seen, depth + 1));

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    out[scrubKey(k, out)] = containsWebhookSecret(k) ? REDACTED : scrubValue(v, seen, depth + 1);
  }
  return out;
}

export function withoutRecordIds(args: readonly unknown[]): unknown[] {
  const seen = new WeakSet<object>();
  return args.map((a) => {
    try {
      return scrubValue(a, seen, 0);
    } catch {
      return REDACTED;
    }
  });
}

export const safeLog = {
  error: (...args: unknown[]): void => console.error(...withoutRecordIds(args)),
  warn: (...args: unknown[]): void => console.warn(...withoutRecordIds(args)),
  info: (...args: unknown[]): void => console.info(...withoutRecordIds(args)),
};
