export const FORWARDED_REQUEST_HEADERS: readonly string[] = ["content-type", "content-encoding", "accept"];
export const RETURNED_RESPONSE_HEADERS: readonly string[] = [
  "content-type",
  "cache-control",
  "x-sentry-rate-limits",
  "retry-after",
];

export const MAX_PROXY_BODY_BYTES = 1_000_000;
export const UPSTREAM_TIMEOUT_MS = 10_000;

export function forwardedRequestHeaders(incoming: Headers): Headers {
  const out = new Headers();
  for (const name of FORWARDED_REQUEST_HEADERS) {
    const value = incoming.get(name);
    if (value !== null) out.set(name, value);
  }
  return out;
}

export function returnedResponseHeaders(upstream: Headers): Headers {
  const out = new Headers();
  for (const name of RETURNED_RESPONSE_HEADERS) {
    const value = upstream.get(name);
    if (value !== null) out.set(name, value);
  }
  return out;
}

const POSTHOG_INGEST_ORIGIN = "https://us.i.posthog.com";
const POSTHOG_ASSETS_ORIGIN = "https://us-assets.i.posthog.com";

export const POSTHOG_ALLOWED_PREFIXES: readonly string[] = ["e", "flags", "decide", "static", "array", "i"];
export const POSTHOG_ALLOWED_METHODS: readonly string[] = ["GET", "POST", "HEAD"];

const SAFE_SEGMENT = /^[A-Za-z0-9._-]+$/;

export function posthogUpstreamUrl(segments: readonly string[], search: string, trailingSlash = false): string | null {
  const first = segments[0];
  if (first === undefined || !POSTHOG_ALLOWED_PREFIXES.includes(first)) return null;
  if (!segments.every((s) => SAFE_SEGMENT.test(s) && s !== "." && s !== "..")) return null;
  const origin = first === "static" || first === "array" ? POSTHOG_ASSETS_ORIGIN : POSTHOG_INGEST_ORIGIN;
  return `${origin}/${segments.join("/")}${trailingSlash ? "/" : ""}${search}`;
}

export const SENTRY_DSN_HOST = "o4511758551941120.ingest.us.sentry.io";
export const SENTRY_PROJECT_ID = "4511758557839360";

export function sentryEnvelopeUpstreamUrl(envelope: Uint8Array): string | null {
  const newline = envelope.indexOf(0x0a);
  const headerBytes = newline === -1 ? envelope : envelope.subarray(0, newline);
  let header: unknown;
  try {
    header = JSON.parse(new TextDecoder().decode(headerBytes));
  } catch {
    return null;
  }
  if (typeof header !== "object" || header === null) return null;
  const dsnRaw = (header as { dsn?: unknown }).dsn;
  if (typeof dsnRaw !== "string") return null;
  let dsn: URL;
  try {
    dsn = new URL(dsnRaw);
  } catch {
    return null;
  }
  const project = dsn.pathname.replace(/^\/+|\/+$/g, "");
  if (dsn.protocol !== "https:" || dsn.hostname !== SENTRY_DSN_HOST || project !== SENTRY_PROJECT_ID) return null;
  return `https://${SENTRY_DSN_HOST}/api/${SENTRY_PROJECT_ID}/envelope/`;
}

export async function readCappedBody(req: Request): Promise<Uint8Array | null> {
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > MAX_PROXY_BODY_BYTES) return null;
  if (!req.body) return new Uint8Array(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_PROXY_BODY_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

export async function forwardUpstream(
  url: string,
  method: string,
  incoming: Headers,
  body: Uint8Array | null,
): Promise<Response> {
  try {
    const upstream = await fetch(url, {
      method,
      headers: forwardedRequestHeaders(incoming),
      body: body && body.byteLength > 0 ? (body.slice().buffer as ArrayBuffer) : undefined,
      redirect: "manual",
      cache: "no-store",
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
    const payload = method === "HEAD" ? null : await upstream.arrayBuffer();
    return new Response(payload, { status: upstream.status, headers: returnedResponseHeaders(upstream.headers) });
  } catch {
    return new Response(null, { status: 502 });
  }
}
