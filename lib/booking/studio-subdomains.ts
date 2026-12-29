import "server-only";
import { isReservedStudioSlug, STUDIO_SLUG_RE } from "@/lib/studios/reserved-identity";

const ORIGIN = "https://hone.care";
const SUFFIX = ".hone.care";
const INFRASTRUCTURE = new Set([
  "kappa", "staging", "preview", "dev", "test", "smtp", "imap", "pop", "mx", "ns1", "ns2", "twilio",
]);

function directLabel(slug: string): boolean {
  return slug.length <= 63 && STUDIO_SLUG_RE.test(slug) && !slug.startsWith("xn--") &&
    !isReservedStudioSlug(slug) && !INFRASTRUCTURE.has(slug);
}

// Security: the hone- prefix keeps aliases outside the namespace studios can claim.
function exceptions(): Map<string, string> {
  const aliases = new Map<string, string>();
  const slugs = new Set<string>();
  const entries = process.env.HONE_BOOKING_SUBDOMAIN_EXCEPTIONS;
  if (!entries) return aliases;
  for (const pair of entries.split(",")) {
    const [label, slug, extra] = pair.split("=");
    if (extra !== undefined || !slug || !label.startsWith("hone-studio-") || label.length > 63 ||
        !STUDIO_SLUG_RE.test(label) || !STUDIO_SLUG_RE.test(slug) || directLabel(slug) ||
        aliases.has(label) || slugs.has(slug)) return new Map();
    aliases.set(label, slug);
    slugs.add(slug);
  }
  return aliases;
}

function mode() {
  if (process.env.VERCEL_ENV !== "production" ||
      process.env.NEXT_PUBLIC_APP_ORIGIN?.replace(/\/+$/, "") !== ORIGIN) return "off";
  return process.env.HONE_BOOKING_SUBDOMAINS;
}

export function publicBookingUrl(slug: string, appOrigin: string): string {
  const origin = appOrigin.replace(/\/+$/, "");
  if (origin === ORIGIN && mode() === "on") {
    if (directLabel(slug)) return "https://" + slug + SUFFIX;
    for (const [label, target] of exceptions()) {
      if (target === slug) return "https://" + label + SUFFIX;
    }
  }
  return origin + "/book/" + slug;
}

type Entry = { kind: "app" } | { kind: "refuse" } | { kind: "redirect"; url: string };

export function studioEntry(host: string, path: string, method: string): Entry {
  if (host === "hone.care") return { kind: "app" };
  const name = host.toLowerCase().replace(/:\d+$/, "").replace(/\.$/, "");
  if (!name.endsWith(SUFFIX) || name === "www.hone.care") return { kind: "app" };

  const state = mode();
  if ((state !== "on" && state !== "verify") || path !== "/" || (method !== "GET" && method !== "HEAD")) {
    return { kind: "refuse" };
  }

  const label = name.slice(0, -SUFFIX.length);
  const slug = directLabel(label) ? label : exceptions().get(label);
  if (!slug) return { kind: "refuse" };
  return { kind: "redirect", url: ORIGIN + "/book/" + slug };
}
