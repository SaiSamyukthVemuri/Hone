import { describe, expect, it } from "vitest";
import {
  buildContentSecurityPolicy,
  senderVerificationHeaders,
  buildGlobalSecurityHeaders,
  buildTokenRoutePrivacyHeaders,
} from "@/lib/security/headers";
const PROD_ARGS = {
  env: "production" as const,
  supabaseUrl: "https://abc123xyz.supabase.co",
};
const DEV_ARGS = {
  env: "development" as const,
  supabaseUrl: "https://abc123xyz.supabase.co",
};
function findHeader(headers: { key: string; value: string }[], key: string) {
  return headers.find((h) => h.key.toLowerCase() === key.toLowerCase());
}
function cspDirective(csp: string, name: string): string {
  const part = csp.split(";").map((s) => s.trim()).find((s) =>
    s === name || s.startsWith(`${name} `),
  );
  return part ?? "";
}
describe("buildGlobalSecurityHeaders", () => {
  const headers = buildGlobalSecurityHeaders(PROD_ARGS);
  it("includes Strict-Transport-Security with one year + includeSubDomains, NO preload", () => {
    const h = findHeader(headers, "Strict-Transport-Security");
    expect(h?.value).toBe("max-age=31536000; includeSubDomains");
    expect(h?.value).not.toContain("preload");
  });
  it("forces X-Frame-Options to DENY (clickjacking protection)", () => {
    const h = findHeader(headers, "X-Frame-Options");
    expect(h?.value).toBe("DENY");
  });
  it("includes X-Content-Type-Options: nosniff", () => {
    const h = findHeader(headers, "X-Content-Type-Options");
    expect(h?.value).toBe("nosniff");
  });
  it("delegates the camera only on a full verification document and retains all other denials", async () => {
    const { readFileSync } = await import("node:fs");
    const global = findHeader(headers, "Permissions-Policy")!.value;
    expect(senderVerificationHeaders()).toEqual([{
      key: "Permissions-Policy",
      value: global.replace('camera=()', 'camera=(self "https://inquiry.withpersona.com")'),
    }]);
    const config = readFileSync("next.config.ts", "utf8");
    expect(config).toMatch(/source: "\/settings\/integrations\/text-messaging",\s*headers: senderVerificationHeaders\(\)/);
    expect(config.indexOf("headers: senderVerificationHeaders()")).toBeGreaterThan(config.indexOf("headers: GLOBAL_SECURITY_HEADERS"));
  });
  it("opens the camera on the texting setup page and on no other page", async () => {
    const { default: config } = await import("@/next.config");
    // @ts-expect-error -- the matcher Next ships has no type declarations
    const { pathToRegexp } = await import("next/dist/compiled/path-to-regexp");
    const rules = await (config as { headers: () => Promise<{ source: string; headers: { key: string; value: string }[] }[]> }).headers();
    const policy = (path: string) => rules
      .filter((rule) => pathToRegexp(rule.source).test(path))
      .flatMap((rule) => rule.headers).filter((h) => h.key === "Permissions-Policy").at(-1)!.value;
    expect(policy("/settings/integrations/text-messaging")).toContain('camera=(self "https://inquiry.withpersona.com")');
    for (const path of ["/", "/settings/integrations", "/settings/integrations/text-messaging/other", "/clients/1", "/portal", "/book/studio"]) {
      expect(policy(path), path).toMatch(/^camera=\(\), /);
    }
  });
  it("global Referrer-Policy is strict-origin-when-cross-origin", () => {
    const h = findHeader(headers, "Referrer-Policy");
    expect(h?.value).toBe("strict-origin-when-cross-origin");
  });
  it("Permissions-Policy locks down camera, microphone, geolocation, payment, ...", () => {
    const h = findHeader(headers, "Permissions-Policy");
    expect(h?.value).toMatch(/^camera=\(\), /);
    expect(h?.value).not.toContain("withpersona");
    expect(h?.value).toContain("microphone=()");
    expect(h?.value).toContain("geolocation=()");
    expect(h?.value).toContain("payment=()");
    expect(h?.value).toContain("usb=()");
    expect(h?.value).toContain("interest-cohort=()");
  });
  it("includes a Content-Security-Policy header", () => {
    const h = findHeader(headers, "Content-Security-Policy");
    expect(h).toBeDefined();
    expect((h?.value ?? "").length).toBeGreaterThan(0);
  });
});
describe("buildContentSecurityPolicy", () => {
  it("includes frame-ancestors 'none' (clickjacking protection)", () => {
    const csp = buildContentSecurityPolicy(PROD_ARGS);
    expect(cspDirective(csp, "frame-ancestors")).toBe(
      "frame-ancestors 'none'",
    );
  });
  it("includes Stripe Elements script, frame, and connect sources", () => {
    const csp = buildContentSecurityPolicy(PROD_ARGS);
    expect(cspDirective(csp, "script-src")).toContain(
      "https://js.stripe.com",
    );
    expect(cspDirective(csp, "frame-src")).toContain(
      "https://js.stripe.com",
    );
    expect(cspDirective(csp, "frame-src")).toContain(
      "https://hooks.stripe.com",
    );
    expect(cspDirective(csp, "connect-src")).toContain(
      "https://api.stripe.com",
    );
    expect(cspDirective(csp, "connect-src")).toContain(
      "https://r.stripe.com",
    );
    expect(cspDirective(csp, "connect-src")).toContain(
      "https://q.stripe.com",
    );
  });
  it("includes https://m.stripe.network in BOTH frame-src and connect-src (Stripe Elements card-entry path)", () => {
    const csp = buildContentSecurityPolicy(PROD_ARGS);
    expect(cspDirective(csp, "frame-src")).toContain(
      "https://m.stripe.network",
    );
    expect(cspDirective(csp, "connect-src")).toContain(
      "https://m.stripe.network",
    );
  });
  it("frames Twilio's compliance form host (per Twilio's Compliance Embed docs), and adds it nowhere else", () => {
    const csp = buildContentSecurityPolicy(PROD_ARGS);
    expect(cspDirective(csp, "frame-src")).toBe(
      "frame-src https://js.stripe.com https://hooks.stripe.com https://m.stripe.network https://*.withpersona.com",
    );
    expect(csp.match(/withpersona/g)).toHaveLength(1);
  });
  it("the policy is global, because in-app navigation keeps the first page's headers; a route-only block would never reach the texting page", async () => {
    const { readFileSync } = await import("node:fs");
    expect(readFileSync("next.config.ts", "utf8")).not.toContain("withpersona");
    expect(readFileSync("lib/settings/nav-registry.ts", "utf8")).toContain('href: "/settings/integrations/text-messaging"');
  });
  it("includes Vercel Analytics + Speed Insights for safe-route mounts", () => {
    const csp = buildContentSecurityPolicy(PROD_ARGS);
    expect(cspDirective(csp, "script-src")).toContain(
      "https://va.vercel-scripts.com",
    );
    expect(cspDirective(csp, "connect-src")).toContain(
      "https://va.vercel-scripts.com",
    );
    expect(cspDirective(csp, "connect-src")).toContain(
      "https://vitals.vercel-insights.com",
    );
  });
  it("scopes Supabase connect-src to the specific project host (HTTPS + WSS)", () => {
    const csp = buildContentSecurityPolicy(PROD_ARGS);
    expect(cspDirective(csp, "connect-src")).toContain(
      "https://abc123xyz.supabase.co",
    );
    expect(cspDirective(csp, "connect-src")).toContain(
      "wss://abc123xyz.supabase.co",
    );
    expect(cspDirective(csp, "connect-src")).not.toContain(
      "https://*.supabase.co",
    );
    expect(cspDirective(csp, "connect-src")).not.toContain(
      "wss://*.supabase.co",
    );
  });
  it("falls back to *.supabase.co (HTTPS + WSS) only when supabaseUrl is missing", () => {
    const csp = buildContentSecurityPolicy({
      env: "production",
      supabaseUrl: null,
    });
    expect(cspDirective(csp, "connect-src")).toContain(
      "https://*.supabase.co",
    );
    expect(cspDirective(csp, "connect-src")).toContain(
      "wss://*.supabase.co",
    );
  });
  it("does NOT include any Sentry domain (Sentry is not installed)", () => {
    const csp = buildContentSecurityPolicy(PROD_ARGS);
    expect(csp).not.toContain("sentry.io");
    expect(csp).not.toContain("ingest.sentry.io");
  });
  it("does NOT include a wildcard `*` source", () => {
    const csp = buildContentSecurityPolicy(PROD_ARGS);
    const tokens = csp.split(/[\s;]+/).filter(Boolean);
    expect(tokens).not.toContain("*");
    expect(csp).not.toMatch(/[a-z-]+-src\s+\*/);
  });
  it("does NOT include fonts.gstatic.com or fonts.googleapis.com (next/font self-hosts)", () => {
    const csp = buildContentSecurityPolicy(PROD_ARGS);
    expect(csp).not.toContain("fonts.gstatic.com");
    expect(csp).not.toContain("fonts.googleapis.com");
  });
  it("script-src never includes data:", () => {
    const csp = buildContentSecurityPolicy(PROD_ARGS);
    expect(cspDirective(csp, "script-src")).not.toContain("data:");
  });
  it("includes upgrade-insecure-requests as a valueless directive", () => {
    const csp = buildContentSecurityPolicy(PROD_ARGS);
    expect(csp).toMatch(/(^|;\s)upgrade-insecure-requests($|;)/);
  });
  it("includes 'unsafe-eval' ONLY in development (Next HMR)", () => {
    const prod = buildContentSecurityPolicy(PROD_ARGS);
    const dev = buildContentSecurityPolicy(DEV_ARGS);
    expect(cspDirective(prod, "script-src")).not.toContain("'unsafe-eval'");
    expect(cspDirective(dev, "script-src")).toContain("'unsafe-eval'");
  });
  it("keeps 'unsafe-inline' in production for the first baseline (Next inline hydration)", () => {
    const prod = buildContentSecurityPolicy(PROD_ARGS);
    expect(cspDirective(prod, "script-src")).toContain("'unsafe-inline'");
  });
});
describe("buildTokenRoutePrivacyHeaders", () => {
  const headers = buildTokenRoutePrivacyHeaders();
  it("returns X-Robots-Tag: noindex, nofollow", () => {
    const h = findHeader(headers, "X-Robots-Tag");
    expect(h?.value).toBe("noindex, nofollow");
  });
  it("returns Referrer-Policy: no-referrer (overrides the global default)", () => {
    const h = findHeader(headers, "Referrer-Policy");
    expect(h?.value).toBe("no-referrer");
  });
});

describe("the bot check host", () => {
  it("is allowed for scripts and frames only when the check is set up", () => {
    const on = buildContentSecurityPolicy({ ...PROD_ARGS, botCheck: true });
    const off = buildContentSecurityPolicy(PROD_ARGS);
    for (const name of ["script-src", "frame-src"]) expect(cspDirective(on, name)).toContain("https://challenges.cloudflare.com");
    expect(off).not.toContain("cloudflare");
  });
});
