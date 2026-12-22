import {
  INTAKE_STEPS, CLIENT_OWNED_RESPONSE_KEYS, type Step,
} from "@/lib/intake/questions";

function whitelist(
  input: unknown,
  admit: (key: string) => boolean,
): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input)) return {};
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (admit(key)) out[key] = value;
  }
  return out;
}

export function sanitizeQuestionResponses(
  input: unknown,
  steps: ReadonlyArray<Step> = INTAKE_STEPS,
): Record<string, unknown> {
  const allowed = new Set(steps.flatMap(s => s.questions.flatMap(q => q.key.startsWith("studio_") ? [q.key] : [q.key, `${q.key}_notes`])));
  return whitelist(input, (key) => allowed.has(key));
}

export function sanitizePractitionerAssistedAnswers(
  input: unknown,
  steps: ReadonlyArray<Step> = INTAKE_STEPS,
  ownedKeys: ReadonlySet<string> = CLIENT_OWNED_RESPONSE_KEYS,
): Record<string, unknown> {
  const allowed = new Set(steps.flatMap(s => s.questions.flatMap(q => q.key.startsWith("studio_") ? [q.key] : [q.key, `${q.key}_notes`])));
  return whitelist(
    input,
    (key) => allowed.has(key) && !ownedKeys.has(key),
  );
}

export function assistedKeysChanged(
  input: unknown,
  stored: Record<string, unknown>,
  ownedKeys: ReadonlySet<string> = CLIENT_OWNED_RESPONSE_KEYS,
): string[] {
  if (!input || typeof input !== "object" || Array.isArray(input)) return [];
  const incoming = input as Record<string, unknown>;
  return Object.keys(incoming).filter((key) => {
    if (!ownedKeys.has(key)) return false;
    return !sameJsonValue(incoming[key], stored[key]);
  });
}

function sameJsonValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  if (typeof a !== typeof b) return false;
  if (typeof a !== "object") return false;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}
