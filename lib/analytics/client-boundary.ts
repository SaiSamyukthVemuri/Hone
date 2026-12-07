import { MARKETING_PAGES } from "@/lib/marketing/content";
import { decodeBounded, redactIdsInPath, redactIdsInValue } from "@/lib/analytics/path-ids";
import { TOKEN_ROUTE_PREFIXES } from "@/lib/security/token-routes";

export const MARKETING_ROUTES: ReadonlySet<string> = new Set(
  MARKETING_PAGES.map((p) => p.path),
);

export const TOKEN_PATH_PREFIXES: readonly string[] = TOKEN_ROUTE_PREFIXES.map(
  (prefix) => `${prefix}/`,
);

const ATTRIBUTION_PARAMS = new Set([
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
]);

const MARKETING_ALLOWED_EVENTS = new Set([
  "$pageview",
  "$pageleave",
  "$autocapture",
  "$rageclick",
  "$dead_click",
]);
const MARKETING_EVENT_PREFIX = "marketing:";

const URL_PROP_KEYS = new Set([
  "$current_url",
  "$referrer",
  "$initial_current_url",
  "$initial_referrer",
  "attr__href",
  "$pathname",
  "$initial_pathname",
  "$session_entry_url",
  "$session_entry_referrer",
  "$session_entry_pathname",
]);

function isUrlPropKey(key: string): boolean {
  return URL_PROP_KEYS.has(key) || /(?:_url|_referrer|_pathname)$/.test(key);
}

const MAX_DEPTH = 8;

export function isMarketingPath(pathname: string): boolean {
  return MARKETING_ROUTES.has(pathname);
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export const AUTOCAPTURE_URL_ALLOWLIST: RegExp[] = [...MARKETING_ROUTES].map(
  (p) =>
    new RegExp(`^https?://[^/]+${p === "/" ? "/" : escapeRegex(p)}/?([?#].*)?$`),
);

function pathnameOf(url: string): string | null {
  try {
    return new URL(url).pathname;
  } catch {
    return null;
  }
}

function isAllowedMarketingEvent(name: string): boolean {
  return (
    MARKETING_ALLOWED_EVENTS.has(name) || name.startsWith(MARKETING_EVENT_PREFIX)
  );
}

export function sanitizeTokenPaths(value: string): string {
  let out = value;
  for (const prefix of TOKEN_PATH_PREFIXES) {
    const re = new RegExp(
      `${prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[^/?#"'\\s]+`,
      "g",
    );
    out = out.replace(re, `${prefix}[token]`);
  }
  return out;
}

export function sanitizeMarketingUrl(raw: string): string {
  let u: URL;
  let relative = false;
  try {
    u = new URL(raw);
  } catch {
    try {
      u = new URL(raw, "https://redacted.invalid");
      relative = true;
    } catch {
      return "[redacted]";
    }
  }
  let pathname = u.pathname;
  let tokenRoute = false;
  for (const prefix of TOKEN_PATH_PREFIXES) {
    if (pathname.startsWith(prefix)) {
      pathname = `${prefix}[token]`;
      tokenRoute = true;
      break;
    }
  }
  if (!tokenRoute && !isMarketingPath(pathname)) pathname = redactIdsInPath(pathname);
  const params = new URLSearchParams();
  for (const [k, v] of u.searchParams) {
    if (ATTRIBUTION_PARAMS.has(k)) params.set(k, redactIdsInValue(v));
  }
  const qs = params.toString();
  const suffix = qs ? `?${qs}` : "";
  return relative ? `${pathname}${suffix}` : `${u.origin}${pathname}${suffix}`;
}

export function sanitizeUrl(url: string): string {
  return sanitizeTokenPaths(url);
}

const CAMPAIGN_PROP = new RegExp(
  "^(?:\\$initial_|\\$session_entry_)?(?:utm_(?:source|medium|campaign|term|content)|" +
    "gclid|gad_source|gclsrc|dclid|gbraid|wbraid|fbclid|msclkid|twclid|li_fat_id|mc_cid|igshid|ttclid|rdt_cid|epik|qclid|sccid|irclid|_kx)$",
);

function redactPathLikeIds(value: string): string {
  const decoded = decodeBounded(value);
  if (decoded === null) return "[token]";
  if (decoded === value && BARE_UUID.test(value)) return value;
  return redactIdsInValue(value);
}
const BARE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function whatwgTrim(value: string): string {
  return value.replace(/^[\u0000-\u0020]+|[\u0000-\u0020]+$/g, "").replace(/[\t\n\r]/g, "");
}
function looksLikeUrl(value: string): boolean {
  const decoded = decodeBounded(value) ?? value;
  try {
    const u = new URL(decoded);
    if (u.protocol === "http:" || u.protocol === "https:") return true;
  } catch {
    // not absolute; may still be app-relative
  }
  const trimmed = whatwgTrim(decoded);
  return trimmed.startsWith("/") || trimmed.startsWith("\\");
}

const NON_HTTP_URL_PLACEHOLDER = "[url]";
const DATA_SCHEMES = new Set(["mailto", "data", "javascript", "blob", "tel", "sms", "file"]);
const SPECIAL_SCHEMES = new Set(["ftp", "ws", "wss", "file"]);
function isNonHttpUrl(value: string): boolean {
  const decoded = whatwgTrim(decodeBounded(value) ?? value);
  const m = /^([a-z][a-z0-9+.-]*):(.*)$/is.exec(decoded);
  if (!m) return false;
  const scheme = m[1]!.toLowerCase();
  if (scheme === "http" || scheme === "https") return false;
  return m[2]!.startsWith("//") || DATA_SCHEMES.has(scheme) || SPECIAL_SCHEMES.has(scheme);
}

const STRUCTURAL_KEYS = new Set(["$elements_chain", "$el_text"]);

function sanitizeKey(key: string, taken: Record<string, unknown>): string {
  const base = redactIdsInValue(key);
  if (!Object.hasOwn(taken, base)) return base;
  let n = 2;
  while (Object.hasOwn(taken, `${base}#${n}`)) n += 1;
  return `${base}#${n}`;
}

function sanitizeProps(value: unknown, key: string, depth: number): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "string") {
    if (depth > MAX_DEPTH) return "[redacted]";
    if (STRUCTURAL_KEYS.has(key)) return redactIdsInValue(sanitizeTokenPaths(value));
    if (CAMPAIGN_PROP.test(key)) return redactIdsInValue(sanitizeTokenPaths(value));
    if (isNonHttpUrl(value)) return NON_HTTP_URL_PLACEHOLDER;
    if (isUrlPropKey(key)) return sanitizeMarketingUrl(value);
    if (looksLikeUrl(value)) return sanitizeMarketingUrl(decodeBounded(value) ?? "[redacted]");
    return redactPathLikeIds(sanitizeTokenPaths(value));
  }
  if (typeof value !== "object") return undefined;
  if (depth > MAX_DEPTH) return "[depth-limited]";
  if (value instanceof URL) return NON_HTTP_URL_PLACEHOLDER;
  if (value instanceof Date) {
    let iso: unknown;
    try {
      const time = Date.prototype.getTime.call(value);
      iso = Number.isFinite(time) ? new Date(time).toISOString() : null;
    } catch {
      return "[unsupported]";
    }
    return sanitizeProps(iso, key, depth + 1);
  }
  for (let owner: object | null = value; owner !== null; owner = Object.getPrototypeOf(owner)) {
    const descriptor = Object.getOwnPropertyDescriptor(owner, "toJSON");
    if (!descriptor) continue;
    if (!Object.hasOwn(descriptor, "value") || typeof descriptor.value === "function") return "[unsupported]";
    break;
  }
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (Object.values(descriptors).some((descriptor) => !Object.hasOwn(descriptor, "value")))
    return "[unsupported]";
  if (Array.isArray(value)) {
    const length = descriptors.length!.value as number;
    const out: unknown[] = new Array(length);
    for (let i = 0; i < length; i += 1) {
      const descriptor = descriptors[String(i)];
      if (descriptor) out[i] = sanitizeProps(descriptor.value, key, depth + 1);
    }
    return out;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return "[unsupported]";
  const out: Record<string, unknown> = {};
  for (const [k, descriptor] of Object.entries(descriptors)) {
    if (descriptor.enumerable) out[sanitizeKey(k, out)] = sanitizeProps(descriptor.value, k, depth + 1);
  }
  return out;
}

type OutgoingEventShape = {
  event?: string;
  properties?: Record<string, unknown>;
  $set?: Record<string, unknown>;
  $set_once?: Record<string, unknown>;
};

export function guardBrowserEvent<T extends OutgoingEventShape | null>(
  event: T,
): T | null {
  if (!event) return event;

  const name = event.event;
  if (typeof name !== "string" || name.length === 0) return null;

  const props = event.properties;
  const currentUrlDescriptor = props && Object.getOwnPropertyDescriptor(props, "$current_url");
  const currentUrl = currentUrlDescriptor && Object.hasOwn(currentUrlDescriptor, "value") &&
    typeof currentUrlDescriptor.value === "string" ? currentUrlDescriptor.value : null;
  const pathname = currentUrl ? pathnameOf(currentUrl) : null;

  if (
    pathname === null ||
    !isMarketingPath(pathname) ||
    !isAllowedMarketingEvent(name)
  ) {
    return null;
  }

  if (props) {
    event.properties = sanitizeProps(props, "", 0) as Record<string, unknown>;
  }
  if (event.$set && typeof event.$set === "object") {
    event.$set = sanitizeProps(event.$set, "", 0) as Record<string, unknown>;
  }
  if (event.$set_once && typeof event.$set_once === "object") {
    event.$set_once = sanitizeProps(event.$set_once, "", 0) as Record<string, unknown>;
  }
  return event;
}
