import {
  isMarketingPath,
  sanitizeMarketingUrl,
} from "@/lib/analytics/client-boundary";
import { TOKEN_ROUTE_PREFIXES } from "@/lib/security/token-routes";
import { redactEncodedSegment } from "@/lib/analytics/path-ids";

function isTokenRoute(pathname: string): boolean {
  return TOKEN_ROUTE_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

export function redactVercelAnalyticsUrl(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  const pathname = u.pathname;

  if (isTokenRoute(pathname)) return null;
  if (isMarketingPath(pathname)) {
    return sanitizeMarketingUrl(`${u.origin}${pathname}${u.search}`);
  }

  const segments = pathname.split("/");
  const out = segments.map((segment, i) => {
    if (segment === "") return segment;
    if (i === 2 && segments[1] === "book") return "[studio]";
    return redactEncodedSegment(segment);
  });
  return `${u.origin}${out.join("/")}`;
}

type UrlEvent = { url: string };

export function redactVercelEvent<E extends UrlEvent>(event: E): E | null {
  const url = redactVercelAnalyticsUrl(event.url);
  return url === null ? null : { ...event, url };
}
