import { describe, expect, it } from "vitest";
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { TOKEN_ROUTE_PREFIXES } from "@/lib/security/token-routes";

const ROOT = process.cwd();
const APP_DIR = join(ROOT, "app");

const CLASSIFIED_NON_BEARER: ReadonlyArray<{ prefix: string; why: string }> = [
  { prefix: "/admin/studios", why: "platform-operator surface behind isAdmin; the segment is a studio row id, not a credential" },
  { prefix: "/book", why: "public booking page keyed by the studio's PUBLIC slug — the slug is meant to be shared" },
  { prefix: "/calendar", why: "authenticated app route; the segment is an appointment row id" },
  { prefix: "/clients", why: "authenticated app route; the segment is a client row id" },
  { prefix: "/financials/statements", why: "authenticated owner-only statements route; the segment is a client row id verified against the signed-in owner's studio, never a credential" },
  { prefix: "/api/clients", why: "authenticated photo re-mint route (FETT HON-43, Codex P1 4307807754); the segment is a client row id behind the session middleware (no exemption) and the handler's own practitioner check" },
  { prefix: "/api/clients/[clientId]/images", why: "same route, nested; the segment is a treatment-image row id, authorised by the shared signer against the session's studio AND the client above it, never a credential" },
  { prefix: "/clients/[id]/sessions", why: "authenticated app route nested under a client; the segment is a session row id and the client id above it is equally not a credential" },
  { prefix: "/clients/[id]/receipts", why: "authenticated owner-only app route nested under a client (HON-140); the segment is a payment attempt row id, scoped by studio and client on read, and not a credential" },
  { prefix: "/e2e-fault", why: "E2E fault-injection harness, not a production surface" },
  { prefix: "/settings/calendar", why: "authenticated Settings route; the segment is a fixed view slug resolved against the per-practitioner Calendar slot (unknown slug is notFound), never a credential" },
  { prefix: "/ingest", why: "same-origin PostHog proxy (app/ingest/[...path], #828 G-07/G-26); the catch-all segments are PostHog SDK endpoint paths (e, flags, static/<version>, array/<public project key>), allowlisted by prefix, never a Hone credential" },
];

function isRouteGroup(segment: string): boolean {
  return segment.startsWith("(") && segment.endsWith(")");
}

function isParallelSlot(segment: string): boolean {
  return segment.startsWith("@");
}

const INTERCEPT_MARKER = /^(?:\(\.\)|\(\.\.\.\)|(?:\(\.\.\))+)/;

function isInterceptingRoute(segment: string): boolean {
  return INTERCEPT_MARKER.test(segment);
}

function stripInterceptMarker(segment: string): string {
  return segment.replace(INTERCEPT_MARKER, "");
}

function isDynamic(segment: string): boolean {
  return segment.startsWith("[") && segment.endsWith("]");
}

function isPrivate(segment: string): boolean {
  return segment.startsWith("_");
}

type DiscoveredRoute = {
  dir: string;
  publicPrefix: string;
};

function containsDynamicSegment(absDir: string): boolean {
  let entries: string[];
  try {
    entries = readdirSync(absDir);
  } catch {
    return false;
  }
  for (const entry of entries) {
    const abs = join(absDir, entry);
    try {
      if (!statSync(abs).isDirectory()) continue;
    } catch {
      continue;
    }
    if (isPrivate(entry)) continue;
    if (isDynamic(entry)) return true;
    if (containsDynamicSegment(abs)) return true;
  }
  return false;
}

function interceptorCarriesDynamicSegment(entry: string, absDir: string): boolean {
  return isDynamic(stripInterceptMarker(entry)) || containsDynamicSegment(absDir);
}

type UnmappableRoute = { dir: string; why: string };

const unmappable: UnmappableRoute[] = [];

function discoverDynamicRoutes(): DiscoveredRoute[] {
  const found: DiscoveredRoute[] = [];

  function walk(absDir: string, urlSegments: string[], relDir: string): void {
    let entries: string[];
    try {
      entries = readdirSync(absDir);
    } catch {
      return;
    }
    for (const entry of entries) {
      const abs = join(absDir, entry);
      let isDir = false;
      try {
        isDir = statSync(abs).isDirectory();
      } catch {
        continue;
      }
      if (!isDir) continue;
      if (isPrivate(entry)) continue;

      const rel = relDir ? `${relDir}/${entry}` : entry;

      if (isInterceptingRoute(entry)) {
        if (interceptorCarriesDynamicSegment(entry, abs)) {
          unmappable.push({
            dir: `app/${rel}`,
            why: "intercepting route containing a dynamic segment — it renders at the intercepted path, which this scan cannot resolve",
          });
        }
        continue;
      }

      if (isDynamic(entry)) {
        found.push({ dir: `app/${rel}`, publicPrefix: `/${urlSegments.join("/")}` });
        walk(abs, [...urlSegments, entry], rel);
        continue;
      }

      const contributesToUrl = !isRouteGroup(entry) && !isParallelSlot(entry);
      walk(abs, contributesToUrl ? [...urlSegments, entry] : urlSegments, rel);
    }
  }

  unmappable.length = 0;
  walk(APP_DIR, [], "");
  return found;
}

function isRegisteredBearer(prefix: string): boolean {
  return TOKEN_ROUTE_PREFIXES.some(
    (p) => prefix === p || prefix.startsWith(`${p}/`),
  );
}

function isClassifiedNonBearer(prefix: string): boolean {
  return CLASSIFIED_NON_BEARER.some((e) => prefix === e.prefix);
}

describe("every dynamic route is classified, so a bearer route cannot arrive unnoticed", () => {
  const discovered = discoverDynamicRoutes();

  it("finds the dynamic routes that actually exist", () => {
    const prefixes = discovered.map((r) => r.publicPrefix);
    expect(prefixes).toContain("/intake");
    expect(prefixes).toContain("/portal/verify");
    expect(prefixes).toContain("/clients");
    expect(prefixes).toContain("/clients/[id]/sessions");
    expect(prefixes).not.toContain("/clients/sessions");
    expect(discovered.length).toBeGreaterThanOrEqual(10);
  });

  it("a route whose public URL cannot be computed FAILS rather than guessing", () => {
    discoverDynamicRoutes();
    expect(
      unmappable,
      `A dynamic route sits under a segment whose public URL this scan cannot ` +
        `resolve, so it can be neither registered nor classified honestly. ` +
        `Either move it to a literal path, or extend this walker to map it ` +
        `deliberately. Offending: ${JSON.stringify(unmappable, null, 2)}`,
    ).toEqual([]);
  });

  it("UNKNOWN dynamic route => FAIL (this is the gate)", () => {
    const unclassified = discovered.filter(
      (r) => !isRegisteredBearer(r.publicPrefix) && !isClassifiedNonBearer(r.publicPrefix),
    );
    expect(
      unclassified,
      `A public dynamic route is neither registered in ` +
        `lib/security/token-routes.ts nor classified non-bearer in this file.\n\n` +
        `If its segment is a BEARER CREDENTIAL — anyone holding the URL can act ` +
        `— add its prefix to TOKEN_ROUTE_PREFIXES in the SAME change that adds ` +
        `the route, or it ships without Referrer-Policy: no-referrer, ` +
        `X-Robots-Tag and Sentry canonicalization.\n\n` +
        `If it is an authenticated row id or deliberately public, add it to ` +
        `CLASSIFIED_NON_BEARER with the reason.\n\n` +
        `Offending: ${JSON.stringify(unclassified, null, 2)}`,
    ).toEqual([]);
  });

  it("a nested dynamic route is NOT blessed by its parent's classification", () => {
    const prefixes = discoverDynamicRoutes().map((r) => r.publicPrefix);
    const blessedByAncestor = prefixes.filter(
      (p) =>
        !isClassifiedNonBearer(p) &&
        !isRegisteredBearer(p) &&
        CLASSIFIED_NON_BEARER.some((e) => p.startsWith(`${e.prefix}/`)),
    );
    expect(
      blessedByAncestor,
      `These routes sit under a non-bearer classification but are not ` +
        `classified themselves. A parent's line must never vouch for a child: ` +
        `classify or register each one. Offending: ${JSON.stringify(blessedByAncestor)}`,
    ).toEqual([]);
  });

  it("a bearer route under a DYNAMIC ancestor fails closed — the registry cannot express it", () => {
    const dynamicAncestor = discovered.filter((r) => r.publicPrefix.includes("["));
    for (const r of dynamicAncestor) {
      expect(
        isRegisteredBearer(r.publicPrefix),
        `${r.dir} sits under a dynamic ancestor, so its prefix ` +
          `"${r.publicPrefix}" cannot appear in TOKEN_ROUTE_PREFIXES — those ` +
          `are literal paths consumed by next.config.ts and the Sentry ` +
          `scrubber. It must be classified non-bearer with a reason, or the ` +
          `route restructured so its prefix is literal.`,
      ).toBe(false);
    }
  });

  it("no route is BOTH registered and classified non-bearer", () => {
    const both = discovered
      .map((r) => r.publicPrefix)
      .filter((p) => isRegisteredBearer(p) && isClassifiedNonBearer(p));
    expect(both).toEqual([]);
  });

  it("every CLASSIFIED_NON_BEARER entry still corresponds to a real route", () => {
    const prefixes = new Set(discovered.map((r) => r.publicPrefix));
    const stale = CLASSIFIED_NON_BEARER.filter(
      (e) => !prefixes.has(e.prefix),
    ).map((e) => e.prefix);
    expect(stale).toEqual([]);
  });

  it("every CLASSIFIED_NON_BEARER entry states a reason", () => {
    for (const e of CLASSIFIED_NON_BEARER) {
      expect(e.why.trim().length, `${e.prefix} needs a reason`).toBeGreaterThan(20);
    }
  });
});

describe("no decoy prefix is registered ahead of a real route", () => {
  it("REVERSE: a waitlist/invitation prefix requires a waitlist/invitation route", () => {
    const discovered = discoverDynamicRoutes();
    const waitlistPrefixes = TOKEN_ROUTE_PREFIXES.filter((p) =>
      /invit|waitlist/i.test(p),
    );
    const waitlistRoutes = discovered.filter((r) => /invit|waitlist/i.test(r.dir));
    if (waitlistRoutes.length === 0) {
      expect(
        waitlistPrefixes,
        `TOKEN_ROUTE_PREFIXES contains a waitlist/invitation prefix but no such ` +
          `route exists under app/. A prefix for a route nobody has written ` +
          `protects nothing. Remove it, or land the route in the same change.`,
      ).toEqual([]);
    } else {
      expect(waitlistPrefixes.length).toBeGreaterThan(0);
    }
  });
});

describe("segment classification — which directories reach the URL", () => {

  it("route groups and parallel slots contribute NOTHING to the URL", () => {
    expect(isRouteGroup("(app)")).toBe(true);
    expect(isRouteGroup("(auth)")).toBe(true);
    expect(isParallelSlot("@modal")).toBe(true);
    expect(isParallelSlot("@sidebar")).toBe(true);
  });

  it("an ordinary directory contributes to the URL", () => {
    expect(isRouteGroup("clients")).toBe(false);
    expect(isParallelSlot("clients")).toBe(false);
    expect(isInterceptingRoute("clients")).toBe(false);
  });

  it("intercepting markers are recognised at all three depths", () => {
    expect(isInterceptingRoute("(.)photo")).toBe(true);
    expect(isInterceptingRoute("(..)photo")).toBe(true);
    expect(isInterceptingRoute("(...)photo")).toBe(true);
  });

  it("ORDER MATTERS: an interceptor must not be read as a route group", () => {
    expect(isInterceptingRoute("(.)photo")).toBe(true);
    expect(isRouteGroup("(.)photo")).toBe(false);
    expect(isInterceptingRoute("(app)")).toBe(false);
  });

  it("containsDynamicSegment keeps the interceptor refusal narrow", () => {
    expect(containsDynamicSegment(join(APP_DIR, "(app)", "clients"))).toBe(true);
    expect(containsDynamicSegment(join(APP_DIR, "demo"))).toBe(false);
    expect(containsDynamicSegment(join(APP_DIR, "no-such-directory"))).toBe(false);
  });

  it("an interceptor may WRAP the dynamic segment, at EVERY marker depth", () => {
    const staticDir = join(APP_DIR, "demo");
    const carries = (seg: string) => interceptorCarriesDynamicSegment(seg, staticDir);

    expect(carries("(.)[token]")).toBe(true);
    expect(carries("(..)[token]")).toBe(true);
    expect(carries("(..)(..)[token]")).toBe(true);
    expect(carries("(...)[token]")).toBe(true);
    expect(carries("(..)(..)(..)[token]")).toBe(true);
    expect(carries("(..)(..)[...slug]")).toBe(true);
    expect(carries("(...)[[...slug]]")).toBe(true);

    expect(carries("(.)photo")).toBe(false);
    expect(carries("(..)(..)photo")).toBe(false);

    expect(
      interceptorCarriesDynamicSegment("(.)clients", join(APP_DIR, "(app)", "clients")),
    ).toBe(true);
  });

  it("recognising a marker and stripping it use ONE definition", () => {
    for (const seg of [
      "(.)[token]",
      "(..)[token]",
      "(..)(..)[token]",
      "(..)(..)(..)[token]",
      "(...)[token]",
      "(.)photo",
    ]) {
      expect(isInterceptingRoute(seg), seg).toBe(true);
      expect(stripInterceptMarker(seg).length, seg).toBeLessThan(seg.length);
    }
    for (const seg of ["[token]", "(app)", "clients", "@modal"]) {
      expect(isInterceptingRoute(seg), seg).toBe(false);
      expect(stripInterceptMarker(seg), seg).toBe(seg);
    }
  });

  it("a dynamic segment is none of the above", () => {
    for (const seg of ["[token]", "[...slug]", "[[...slug]]"]) {
      expect(isDynamic(seg)).toBe(true);
      expect(isRouteGroup(seg)).toBe(false);
      expect(isParallelSlot(seg)).toBe(false);
      expect(isInterceptingRoute(seg)).toBe(false);
    }
  });
});
