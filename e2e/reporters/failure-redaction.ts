import { stripVTControlCharacters } from "node:util";

import { OPAQUE_SEGMENT, UUID_SEGMENT } from "@/lib/analytics/path-ids";
import { redactString } from "@/lib/observability/sentry-scrub";

const HIDDEN = "[Redacted]";
export const STRUCTURED = "structured data, not shown here";
const MAX_INPUT = 5_000;
const MAX_SHOWN = 240;

const EMAIL = /[^\s"'<>()]+@[\w.-]+\.[a-z]{2,}/gi;
const HEADER = /\b(set-cookie|cookie|(?:proxy-)?authorization|x-[\w-]*(?:key|token|secret|signature))\b["']?\s*[:=].*/gi;
const URL_LOGIN = /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@"']+@/gi;
const QUERY = /[?#](?=[\w.%[\]-]+=)[^\s"'<>)]*/g;
const ASSIGNED =
  /\b([\w-]*(?:password|passwd|secret|token|api[_-]?key|otp)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;&]+)/gi;
const SIGNED_TOKEN = /\beyJ[\w.-]+/g;
const PROVIDER_KEY = /\b(?:[srp]k_(?:test|live)_|whsec_|re_)\w+/g;
const LONG_RUN = /[A-Za-z0-9_-]{20,}/g;
const PLAIN_WORD = /^(?:[A-Z]?[a-z]+|[A-Z]+|\d+)?$/;
// Dates look like phone numbers to redactString, and calendar tests fail on dates.
const DATE = /((?<![\w@.+-])\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?(?![\w@+-]))/;

const JSON_START = /[{[]\s*\\?["{[]|(?<![,(]\s?)\{\s*[\w$]+\s*:/;
const PRINTED_OBJECT = /^(?:[A-Za-z][\w.]*\s*)?[{[<]|^["'\x60]\s*[{[<]/;
const FORM_BODY = /^["'\x60]?[\w.%[\]-]+=[^&\s]*(?:&[\w.%[\]-]+=[^&\s]*)+/;
// A bare number is a measurement. Its digits would otherwise look like a phone number, and its "<" like a page.
const MEASUREMENT = /^(?:not\s+)?(?:[<>]=?\s*)?-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/;
const TYPED = /^(Fill|Type|Insert|Press sequentially|Press|Set input value)\s+"/;

const SECRET_NAME = /(?:KEY|SECRET|TOKEN|PASSWORD|SALT|COOKIE|DB_URL|DATABASE_URL|_SID)$/i;

export function secretValues(...envs: (Record<string, string | undefined> | undefined)[]): string[] {
  const values = envs.flatMap((env) =>
    Object.entries(env ?? {}).flatMap(([name, value]) => (SECRET_NAME.test(name) && value && value.length >= 8 ? [value] : [])),
  );
  return [...new Set(values)].sort((a, b) => b.length - a.length);
}

function hideOpaque(run: string): string {
  if (UUID_SEGMENT.test(run) || !OPAQUE_SEGMENT.test(run)) return run;
  return run.split(/[_-]/).every((part) => PLAIN_WORD.test(part)) ? run : HIDDEN;
}

export function redactText(input: string, secrets: string[] = []): string {
  let text = stripVTControlCharacters(input).slice(0, MAX_INPUT);
  for (const secret of secrets) text = text.replaceAll(secret, HIDDEN);
  text = text
    .replace(HEADER, (_match, name: string) => name + ": " + HIDDEN)
    .replace(EMAIL, HIDDEN)
    .replace(URL_LOGIN, (_match, scheme: string) => scheme + HIDDEN + "@")
    .replace(QUERY, "")
    .replace(ASSIGNED, (_match, label: string) => label + HIDDEN)
    .replace(SIGNED_TOKEN, HIDDEN)
    .replace(PROVIDER_KEY, HIDDEN)
    .replace(LONG_RUN, hideOpaque);
  return text
    .split(DATE)
    .map((part, i) => (i % 2 === 1 ? part : redactString(part)))
    .join("");
}

/** One redacted line, short enough to scan. Redacts before it cuts, so a cut can never expose half a secret. */
export function oneLine(input: string, secrets: string[] = []): string {
  const text = redactText(input, secrets).replace(/\s+/g, " ").trim();
  return text.length > MAX_SHOWN ? text.slice(0, MAX_SHOWN) + "..." : text;
}

/** An expected or received value. Objects, pages and request bodies are never printed, only named as structured data. */
export function describeValue(raw: string, secrets: string[] = []): string {
  const value = stripVTControlCharacters(raw).trim();
  if (MEASUREMENT.test(value) && !secrets.some((secret) => value.includes(secret))) return value;
  if (value.startsWith("not ") && PRINTED_OBJECT.test(value.slice(4))) return "not [" + STRUCTURED + "]";
  if (PRINTED_OBJECT.test(value) || FORM_BODY.test(value)) return STRUCTURED;
  const start = value.search(JSON_START);
  return start < 0 ? oneLine(value, secrets) : oneLine(value.slice(0, start), secrets) + " [" + STRUCTURED + "]";
}

/** Playwright puts the typed text in the step title. The field is useful, the text is not. */
export function describeStep(title: string, secrets: string[] = []): string {
  const verb = TYPED.exec(title)?.[1];
  if (!verb) return oneLine(title, secrets);
  const target = Math.max(...[" locator(", " getBy", " frameLocator("].map((s) => title.lastIndexOf(s)));
  return oneLine(verb + " [typed text hidden]" + (target < 0 ? "" : title.slice(target)), secrets);
}
