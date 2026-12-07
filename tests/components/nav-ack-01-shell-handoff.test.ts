import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
const ROOT = path.resolve(__dirname, "../..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");
const MOBILE_MENU = "app/(app)/MobileMenu.tsx";
const GLOBAL_SEARCH = "app/(app)/GlobalSearch.tsx";
const codeOnly = (source: string) =>
  source
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .split("\n")
    .filter((line) => !/^\s*\/\//.test(line))
    .join("\n")
    .replace(/\/\*[\s\S]*?\*\//g, "");
const SURFACES = [
  { name: "MobileMenu", rel: MOBILE_MENU },
  { name: "GlobalSearch", rel: GLOBAL_SEARCH },
] as const;
describe("NAV-ACK-01 · the rejected control-local patch cannot return", () => {
  for (const { name, rel } of SURFACES) {
    it(`${name}: does not use PendingLink / PendingContainerLink / useLinkStatus`, () => {
      const code = codeOnly(read(rel));
      expect(code).not.toContain("PendingLink");
      expect(code).not.toContain("PendingContainerLink");
      expect(code).not.toContain("useLinkStatus");
    });
  }
});
describe("NAV-ACK-01 · the acknowledgement host outlives the panel", () => {
  for (const { name, rel } of SURFACES) {
    it(`${name}: the mark and the live region render outside the open guard`, () => {
      const code = codeOnly(read(rel));
      expect(code).toMatch(/(?:\{|=)\s*open\s*&&/);
      expect(code).toContain('data-nav-pending="true"');
      expect(code).not.toMatch(/open\s*&&[\s\S]{0,400}data-nav-pending/);
      const status = code.search(/<span\s+role="status"/);
      const guard = code.search(/(?:\{|=)\s*open\s*&&/);
      expect(status, `${name}: the live region exists`).toBeGreaterThan(-1);
      expect(guard, `${name}: the panel is gated on open`).toBeGreaterThan(-1);
      expect(
        status,
        `${name}: role="status" must render OUTSIDE the open guard, or the acknowledgement dies with the panel`,
      ).toBeLessThan(guard);
    });
    it(`${name}: role="status" is mounted unconditionally, empty at rest`, () => {
      const code = codeOnly(read(rel));
      expect(code).not.toMatch(/navPending\s*&&\s*\(?\s*<span\s+role="status"/);
      expect(code).toMatch(/<span\s+role="status"\s+className="sr-only">/);
      expect(code).toMatch(/:\s*""/);
    });
    it(`${name}: the mark is aria-hidden, so the state is announced once`, () => {
      const code = codeOnly(read(rel));
      const marks = code.split('data-nav-pending="true"').slice(1);
      expect(marks.length).toBeGreaterThan(0);
      for (const after of marks) {
        expect(after.slice(0, 120)).toContain('aria-hidden="true"');
      }
      expect(code).not.toMatch(/<Spinner[^>]*\blabel=/);
    });
  }
});
describe("NAV-ACK-01 · ordinary link semantics survive", () => {
  for (const { name, rel } of SURFACES) {
    it(`${name}: a same-route activation arms nothing, so it cannot strand`, () => {
      const code = codeOnly(read(rel));
      expect(code).toContain("new URL(href, window.location.href)");
      expect(code).toContain("target.pathname === window.location.pathname");
      expect(code).toContain("target.search === window.location.search");
      const body = code.slice(code.indexOf("function navigate"));
      const sameRouteAt = body.indexOf("target.pathname === window.location.pathname");
      const lockAt = body.indexOf("navLockRef.current = true");
      expect(sameRouteAt).toBeGreaterThan(-1);
      expect(lockAt).toBeGreaterThan(sameRouteAt);
    });
    it(`${name}: an anchor on the CURRENT page still navigates, and is not armed`, () => {
      const code = codeOnly(read(rel));
      expect(
        code,
        `${name}: the hash must take part in the no-op decision`,
      ).toContain("target.hash !== window.location.hash");
      const body = code.slice(code.indexOf("function navigate"));
      const hashAt = body.indexOf("target.hash !== window.location.hash");
      const lockAt = body.indexOf("navLockRef.current = true");
      expect(hashAt).toBeGreaterThan(-1);
      expect(
        lockAt,
        `${name}: the hash-only push must be issued before anything is armed`,
      ).toBeGreaterThan(hashAt);
      const hashBranch = body.slice(hashAt, lockAt);
      expect(
        hashBranch,
        `${name}: the hash-only branch must push`,
      ).toContain("router.push(href)");
      expect(
        hashBranch,
        `${name}: the hash-only branch must not arm the acknowledgement`,
      ).not.toContain("startNav(");
    });
  }
});
describe("NAV-ACK-01 · scope stays bounded", () => {
  it("adds no dependency", () => {
    const pkg = JSON.parse(read("package.json")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const all = Object.keys({
      ...(pkg.dependencies ?? {}),
      ...(pkg.devDependencies ?? {}),
    });
    for (const banned of [
      "nprogress",
      "@tanstack/react-router",
      "framer-motion",
      "motion",
      "react-transition-group",
    ]) {
      expect(all).not.toContain(banned);
    }
  });
  it("GlobalSearch still closes AND clears its query", () => {
    const code = codeOnly(read(GLOBAL_SEARCH));
    expect(code).toMatch(/const close = \(\) => \{[\s\S]{0,120}setQuery\(""\)/);
  });
});
