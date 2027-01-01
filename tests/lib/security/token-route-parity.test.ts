import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  TOKEN_ROUTE_PREFIXES,
  TOKEN_ROUTE_PATTERNS,
  TOKEN_PLACEHOLDER,
  canonicalizeTokenPaths,
} from "@/lib/security/token-routes";
import { scrubErrorEvent } from "@/lib/observability/sentry-scrub";
import type { ErrorEvent } from "@sentry/nextjs";
const ROOT = process.cwd();
describe("the registry is the single source for both consumers", () => {
  it("next.config.ts imports the registry instead of redeclaring the list", () => {
    const src = readFileSync(join(ROOT, "next.config.ts"), "utf8");
    expect(src).toContain('from "./lib/security/token-routes"');
    expect(src).not.toMatch(/const\s+TOKEN_ROUTE_PATTERNS\s*=\s*\[/);
    expect(src).toContain("TOKEN_ROUTE_PATTERNS.map");
  });
  it("the Sentry scrubber consumes the same registry", () => {
    const src = readFileSync(
      join(ROOT, "lib/observability/sentry-scrub.ts"),
      "utf8",
    );
    expect(src).toContain("@/lib/security/token-routes");
    expect(src).toContain("canonicalizeTokenPaths");
  });
  it("every header pattern maps to exactly one canonicalized prefix", () => {
    expect(TOKEN_ROUTE_PATTERNS).toHaveLength(TOKEN_ROUTE_PREFIXES.length);
    for (const prefix of TOKEN_ROUTE_PREFIXES) {
      expect(TOKEN_ROUTE_PATTERNS).toContain(`${prefix}/:token*`);
    }
  });
  it("the eight expected families are present — a removal must be deliberate", () => {
    expect([...TOKEN_ROUTE_PREFIXES].sort()).toEqual([
      "/calendar-feed",
      "/cancel",
      "/intake",
      "/invitation",
      "/manage",
      "/portal/signup",
      "/portal/verify",
      "/reschedule",
      "/text-consent",
      "/waitlist-texts",
    ]);
  });
});
describe("every registered family is actually canonicalized", () => {
  for (const prefix of TOKEN_ROUTE_PREFIXES) {
    it(`${prefix} :: credential removed from path, transaction and URL`, () => {
      const secret = "PARITYCANARY7bXq2mVnR4tLwZ9kJdY6hGpF3sC";
      expect(canonicalizeTokenPaths(`${prefix}/${secret}`)).toBe(
        `${prefix}/${TOKEN_PLACEHOLDER}`,
      );
      const out = scrubErrorEvent({
        event_id: "p1",
        transaction: `GET ${prefix}/${secret}`,
        request: { url: `https://hone.care${prefix}/${secret}?a=1#f` },
      } as ErrorEvent);
      expect(JSON.stringify(out)).not.toContain(secret);
      expect(String(out.transaction)).toContain(prefix);
    });
  }
});
describe("the Sentry hooks stay wired in all three runtimes", () => {
  const RUNTIMES = [
    "instrumentation-client.ts",
    "sentry.server.config.ts",
    "sentry.edge.config.ts",
  ];
  for (const file of RUNTIMES) {
    it(`${file} keeps sendDefaultPii:false and all three scrub hooks`, () => {
      const src = readFileSync(join(ROOT, file), "utf8");
      expect(src).toMatch(/sendDefaultPii:\s*false/);
      expect(src).toContain(
        file === "sentry.server.config.ts"
          ? "beforeSend: beforeSendWithE2eFaultSuppression"
          : "beforeSend: scrubErrorEvent",
      );
      expect(src).toContain("beforeSendTransaction: scrubTransactionEvent");
      expect(src).toContain("beforeBreadcrumb: scrubBreadcrumb");
      expect(src).toContain("@/lib/observability/sentry-scrub");
      expect(src).not.toContain("canonicalizeTokenPaths");
    });
    it(`${file} does not enable replay, logs, or PII-bearing capture`, () => {
      const src = readFileSync(join(ROOT, file), "utf8");
      expect(src).not.toMatch(/replaysSessionSampleRate:\s*(?!0)[0-9.]+/);
      expect(src).not.toMatch(/replaysOnErrorSampleRate:\s*(?!0)[0-9.]+/);
      expect(src).not.toMatch(/replayIntegration\s*\(/);
      expect(src).not.toMatch(/enableLogs:\s*true/);
      expect(src).not.toMatch(/sendDefaultPii:\s*true/);
      expect(src).not.toMatch(/maxRequestBodySize|sendRequestBodies/);
    });
  }
});
