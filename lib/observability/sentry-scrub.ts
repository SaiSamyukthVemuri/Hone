import type { Breadcrumb, ErrorEvent, Event } from "@sentry/nextjs";
import { canonicalizeTokenPaths, hideStudioInPath } from "@/lib/security/token-routes";

const REDACTED = "[Redacted]";
const MAX_DEPTH = 8;

const SENSITIVE_KEY_RE = new RegExp(
  [
    "pass(word|wd)?",
    "secret",
    "api[_-]?key",
    "apikey",
    "authoriz",
    "auth[_-]?token",
    "access[_-]?token",
    "refresh[_-]?token",
    "provider[_-]?token",
    "id[_-]?token",
    "\\btoken\\b",
    "session",
    "cookie",
    "csrf",
    "\\bjwt\\b",
    "bearer",
    "^sb[-_]",
    "supabase",
    "e[-_]?mail",
    "phone",
    "mobile",
    "^tel$",
    "telephone",
    "\\bfax\\b",
    "(client|patient|customer|first|last|full|preferred|display|given|family|middle|maiden|legal)[_-]?name",
    "^name$",
    "dob",
    "birth",
    "\\bssn\\b",
    "\\bsin\\b",
    "insurance",
    "address",
    "street",
    "postal",
    "\\bzip\\b",
    "note",
    "observation",
    "consult",
    "assessment",
    "clinical",
    "diagnos",
    "treatment",
    "probe",
    "intensity",
    "modalit",
    "insertion",
    "galvanic",
    "thermolysis",
    "blend",
    "reaction",
    "\\bhistory\\b",
    "skin",
    "\\bhair\\b",
    "lesion",
  ].join("|"),
  "i",
);

const EMAIL_RE = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;
const JWT_RE = /\beyJ[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+/g;
const BEARER_RE = /\bBearer\s+[a-zA-Z0-9._~+/=-]+/gi;
const SUPABASE_TOKEN_RE =
  /\bsb[-_][a-z0-9-]+-auth-token\b|\bsbp_[a-z0-9]+\b|\bservice_role\b/gi;
const TWILIO_ACCOUNT_RE = /\b(?:AC|BU)[0-9a-f]{32}\b/gi;
const RECORD_ID_PLACEHOLDER = "[id]";
const RECORD_ID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const HAS_RECORD_ID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const MAX_DECODE_ROUNDS = 4;

function decodeAsciiEscapes(text: string): string {
  return text.replace(/%([0-7][0-9a-f])/gi, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)));
}

function replaceRecordIds(text: string): string {
  if (!text.includes("%")) return text.replace(RECORD_ID_RE, RECORD_ID_PLACEHOLDER);
  return text
    .split(/(\s+)/)
    .map((token) => {
      if (!token.includes("%")) return token.replace(RECORD_ID_RE, RECORD_ID_PLACEHOLDER);
      let decoded = token;
      for (let round = 0; round < MAX_DECODE_ROUNDS; round += 1) {
        const next = decodeAsciiEscapes(decoded);
        if (next === decoded) break;
        decoded = next;
      }
      if (decodeAsciiEscapes(decoded) !== decoded) return REDACTED;
      if (decoded !== token && HAS_RECORD_ID.test(decoded)) {
        return decoded.replace(RECORD_ID_RE, RECORD_ID_PLACEHOLDER);
      }
      return token.replace(RECORD_ID_RE, RECORD_ID_PLACEHOLDER);
    })
    .join("");
}
const PHONE_RE = /(?<!\d)\+?\d[\d\s().-]{7,}\d(?!\d)/g;
const URL_QUERY_RE = /((?:\bhttps?:\/\/|(?<![\w.~-])\/)[^\s?#"'<>]*)[?#][^\s"'<>]*/gi;
const DB_KEY_DETAIL_RE = /\bKey \(([^()]*)\)=\((?:[^()]|\([^()]*\))*\)/g;

const UI_ATTRIBUTE_VALUE = /\[([A-Za-z][\w:-]*)="[\s\S]*?"\](?=\[|\s>\s|$)/g;

// Security: element names carry aria-label/title/name/alt text, which can hold client names.
function withoutAttributeValues(target: string): string {
  const stripped = target.replace(UI_ATTRIBUTE_VALUE, "[$1]");
  return stripped.includes('"') ? "[element]" : stripped;
}

const SERIALIZED_ELEMENT_RE = /\[HTMLElement: ([\s\S]*)\]/g;

export function redactString(input: string): string {
  const text = input.replace(SERIALIZED_ELEMENT_RE, (_m, target: string) => `[HTMLElement: ${withoutAttributeValues(target)}]`);
  // Security: cut the query before ids are decoded; a decoded space would end the match and leave the rest.
  return replaceRecordIds(hideStudioInPath(canonicalizeTokenPaths(text)).replace(URL_QUERY_RE, "$1"))
    .replace(DB_KEY_DETAIL_RE, (_m, columns: string) => `Key (${columns})=(${REDACTED})`)
    .replace(URL_QUERY_RE, "$1")
    .replace(EMAIL_RE, REDACTED)
    .replace(JWT_RE, REDACTED)
    .replace(BEARER_RE, REDACTED)
    .replace(SUPABASE_TOKEN_RE, REDACTED)
    .replace(TWILIO_ACCOUNT_RE, REDACTED)
    .replace(PHONE_RE, REDACTED);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

const STANDARD_CONTEXT_KEYS = new Set([
  "trace",
  "runtime",
  "os",
  "device",
  "browser",
  "app",
  "culture",
  "cloud_resource",
  "gpu",
  "state",
  "profile",
  "response",
  "monitor",
]);

type ScrubOpts = { redactKeys: boolean };

function scrubKey(key: string, taken: Record<string, unknown>): string {
  const base = replaceRecordIds(key);
  if (!Object.hasOwn(taken, base)) return base;
  let n = 2;
  while (Object.hasOwn(taken, `${base}#${n}`)) n += 1;
  return `${base}#${n}`;
}

function withoutRecordIds(
  value: unknown,
  seen: WeakSet<object>,
  depth: number,
  maxDepth: number = MAX_DEPTH,
): unknown {
  if (typeof value === "string") return replaceRecordIds(value);
  if (value === null || typeof value !== "object") return value;
  if (depth > maxDepth) return REDACTED;
  if (seen.has(value)) return REDACTED;
  seen.add(value);
  if (Array.isArray(value)) return value.map((v) => withoutRecordIds(v, seen, depth + 1, maxDepth));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    out[scrubKey(k, out)] = withoutRecordIds(v, seen, depth + 1, maxDepth);
  }
  return out;
}

const SWEEP_MAX_DEPTH = 24;

function sweepRecordIds<T>(value: T): T {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return withoutRecordIds(value, new WeakSet(), 0, SWEEP_MAX_DEPTH) as T;
  }
  const { sdkProcessingMetadata, ...wire } = value as Record<string, unknown>;
  const swept = withoutRecordIds(wire, new WeakSet(), 0, SWEEP_MAX_DEPTH) as Record<string, unknown>;
  if (isRecord(sdkProcessingMetadata)) {
    const dsc = sdkProcessingMetadata.dynamicSamplingContext;
    swept.sdkProcessingMetadata =
      dsc === undefined
        ? sdkProcessingMetadata
        : { ...sdkProcessingMetadata, dynamicSamplingContext: withoutRecordIds(dsc, new WeakSet(), 0, SWEEP_MAX_DEPTH) };
  } else if (sdkProcessingMetadata !== undefined) {
    swept.sdkProcessingMetadata = sdkProcessingMetadata;
  }
  restoreDebugIds(wire.debug_meta, swept.debug_meta);
  return swept as T;
}

function restoreDebugIds(original: unknown, swept: unknown): void {
  if (!isRecord(original) || !isRecord(swept)) return;
  const from = original.images;
  const to = swept.images;
  if (!Array.isArray(from) || !Array.isArray(to)) return;
  from.forEach((image, i) => {
    const target = to[i];
    if (isRecord(image) && isRecord(target) && typeof image.debug_id === "string") {
      target.debug_id = image.debug_id;
    }
  });
}

function deepScrub(
  value: unknown,
  opts: ScrubOpts,
  seen: WeakSet<object>,
  depth: number,
): unknown {
  if (depth > MAX_DEPTH) return REDACTED;
  if (typeof value === "string") return redactString(value);
  if (typeof value !== "object" || value === null) return value;
  if (seen.has(value)) return REDACTED;
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((v) => deepScrub(v, opts, seen, depth + 1));
  }

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    const key = scrubKey(k, out);
    if (opts.redactKeys && SENSITIVE_KEY_RE.test(k)) {
      out[key] = REDACTED;
    } else {
      out[key] = deepScrub(v, opts, seen, depth + 1);
    }
  }
  return out;
}

function scrubContexts(
  contexts: Record<string, unknown>,
  seen: WeakSet<object>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [rawKey, ctx] of Object.entries(contexts)) {
    const key = scrubKey(rawKey, out);
    if (STANDARD_CONTEXT_KEYS.has(key)) {
      const scrubbed = deepScrub(
        key === "trace" && isRecord(ctx) ? stripTraceContext(ctx) : ctx,
        { redactKeys: false },
        seen,
        0,
      );
      if (key === "device" && isRecord(scrubbed) && "name" in scrubbed) {
        delete scrubbed.name;
      }
      out[key] = scrubbed;
    } else {
      out[key] = deepScrub(ctx, { redactKeys: true }, seen, 0);
    }
  }
  return out;
}

function sanitizeUrlString(url: string): string {
  const canonical = canonicalizeTokenPaths(url);
  return redactString(canonical.split("?")[0].split("#")[0]);
}

function scrubRequest(request: Record<string, unknown>): void {
  delete request.cookies;
  delete request.headers;
  delete request.query_string;
  if (typeof request.url === "string") {
    request.url = sanitizeUrlString(request.url);
  }
  if (request.data !== undefined) {
    request.data = deepScrub(
      request.data,
      { redactKeys: true },
      new WeakSet(),
      0,
    );
  }
}

function stripLabelQuery(label: string): string {
  return label.replace(
    /^((?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+)?(\/\S*|https?:\/\/\S*)/,
    (_m, method: string | undefined, url: string) => `${method ?? ""}${sanitizeUrlString(url)}`,
  );
}

const SPAN_URL_KEYS = ["http.url", "url.full", "url", "url.original", "http.target", "url.path"];
const SPAN_QUERY_KEYS = [
  "url.query",
  "http.query",
  "url.fragment",
  "http.fragment",
  "http.request.header.next_router_state_tree",
];
const REQUEST_HEADER_URL_KEYS = ["http.request.header.referer", "http.request.header.next_url"];

function stripSpanUrlData(data: Record<string, unknown>): void {
  for (const key of [...SPAN_URL_KEYS, ...REQUEST_HEADER_URL_KEYS]) {
    if (typeof data[key] === "string") data[key] = sanitizeUrlString(data[key] as string);
  }
  for (const key of SPAN_QUERY_KEYS) delete data[key];
}

const ELEMENT_DATA_KEY = /^(?:browser\.web_vital\.)?(?:lcp\.element|cls\.source\.\d+)$/;

function stripElementData(data: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(data)) {
    if (ELEMENT_DATA_KEY.test(key) && typeof value === "string") data[key] = withoutAttributeValues(value);
  }
}

function spanOp(span: Record<string, unknown>): string {
  if (typeof span.op === "string") return span.op;
  const op = isRecord(span.data) ? span.data["sentry.op"] : undefined;
  return typeof op === "string" ? op : "";
}

function stripTraceContext(ctx: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...ctx };
  if (typeof out.description === "string") out.description = stripLabelQuery(out.description);
  if (isRecord(out.data)) {
    const data = { ...out.data };
    stripSpanUrlData(data);
    stripElementData(data);
    out.data = data;
  }
  return out;
}

export function scrubBreadcrumb(breadcrumb: Breadcrumb): Breadcrumb | null {
  if (breadcrumb.category === "console") return null;

  if (typeof breadcrumb.message === "string") {
    const message = breadcrumb.category?.startsWith("ui.") ? withoutAttributeValues(breadcrumb.message) : breadcrumb.message;
    breadcrumb.message = redactString(message);
  }

  const data = breadcrumb.data;
  if (isRecord(data)) {
    if (
      (breadcrumb.category === "fetch" || breadcrumb.category === "xhr") &&
      typeof data.url === "string"
    ) {
      data.url = sanitizeUrlString(data.url);
    }
    if (breadcrumb.category === "navigation") {
      for (const key of ["from", "to", "url"]) {
        if (typeof data[key] === "string") data[key] = sanitizeUrlString(data[key] as string);
      }
    }
    breadcrumb.data = deepScrub(
      data,
      { redactKeys: true },
      new WeakSet(),
      0,
    ) as Breadcrumb["data"];
  }

  return sweepRecordIds(breadcrumb);
}

function scrubEventCommon<T extends Event>(event: T): T {
  const seen = new WeakSet<object>();

  if (typeof event.message === "string") {
    event.message = redactString(event.message);
  }

  const logentry = (event as { logentry?: unknown }).logentry;
  if (logentry !== undefined) {
    (event as { logentry?: unknown }).logentry = deepScrub(logentry, { redactKeys: true }, seen, 0);
  }
  if (Array.isArray(event.fingerprint)) {
    event.fingerprint = event.fingerprint.map((f) => (typeof f === "string" ? redactString(f) : f));
  }

  if (typeof event.transaction === "string") {
    event.transaction = redactString(stripLabelQuery(event.transaction));
  }

  if (event.exception?.values) {
    event.exception.values = event.exception.values.map((ex) => {
      if (typeof ex.value === "string") ex.value = redactString(ex.value);
      return withoutRecordIds(ex, seen, 0) as typeof ex;
    });
  }
  const threads = (event as { threads?: unknown }).threads;
  if (threads !== undefined) {
    (event as { threads?: unknown }).threads = withoutRecordIds(threads, seen, 0);
  }

  if (isRecord(event.request)) scrubRequest(event.request);

  if (isRecord(event.user)) {
    delete event.user.email;
    delete event.user.username;
    delete event.user.ip_address;
    event.user = deepScrub(
      event.user,
      { redactKeys: true },
      seen,
      0,
    ) as T["user"];
  }

  if (event.extra) {
    event.extra = deepScrub(
      event.extra,
      { redactKeys: true },
      seen,
      0,
    ) as T["extra"];
  }

  if (event.tags) {
    event.tags = deepScrub(
      event.tags,
      { redactKeys: true },
      seen,
      0,
    ) as T["tags"];
  }

  if (isRecord(event.contexts)) {
    event.contexts = scrubContexts(event.contexts, seen) as T["contexts"];
  }

  if (Array.isArray(event.breadcrumbs)) {
    event.breadcrumbs = event.breadcrumbs
      .map((b) => scrubBreadcrumb(b))
      .filter((b): b is Breadcrumb => b !== null);
  }

  return event;
}

export function scrubErrorEvent(event: ErrorEvent): ErrorEvent {
  return sweepRecordIds(scrubEventCommon(event));
}

export function scrubTransactionEvent<T extends Event>(event: T): T {
  scrubEventCommon(event);

  if (Array.isArray(event.spans)) {
    for (const span of event.spans) scrubSpanFields(span as unknown as Record<string, unknown>);
  }

  return sweepRecordIds(event);
}

function scrubSpanFields(s: Record<string, unknown>): void {
  if (typeof s.description === "string") {
    const description = spanOp(s).startsWith("ui.") ? withoutAttributeValues(s.description) : s.description;
    s.description = redactString(stripLabelQuery(description));
  }
  if (isRecord(s.data)) {
    stripSpanUrlData(s.data);
    stripElementData(s.data);
    s.data = deepScrub(s.data, { redactKeys: true }, new WeakSet(), 0);
  }
}

export function scrubSpan<T extends { description?: string; data?: object }>(span: T): T {
  scrubSpanFields(span as unknown as Record<string, unknown>);
  return sweepRecordIds(span);
}

export function tracesSampleRate(): number {
  return process.env.NODE_ENV === "production" ? 0.1 : 1;
}
