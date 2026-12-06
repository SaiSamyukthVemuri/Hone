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

describe("NAV-ACK-01 · the comment stripper itself", () => {
  for (const { name, rel } of SURFACES) {
    it(`${name}: keeps code and drops prose`, () => {
      const code = codeOnly(read(rel));
      expect(code).toContain("useTransition");
      expect(code).toContain("startNav");
      expect(code).toContain('role="status"');
      expect(code).not.toContain("NAV-ACK-01");
    });
  }
});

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

    it(`${name}: reduced motion comes from the spinner primitive, not a local animation`, () => {
      const code = codeOnly(read(rel));
      expect(code).toContain("spinnerClasses");
      expect(code).not.toContain("animate-spin");
    });
  }
});

describe("NAV-ACK-01 · ordinary link semantics survive", () => {
  for (const { name, rel } of SURFACES) {
    it(`${name}: modified and non-primary clicks are handed to the browser`, () => {
      const code = codeOnly(read(rel));
      for (const key of ["metaKey", "ctrlKey", "shiftKey", "altKey"]) {
        expect(code).toContain(`e.${key}`);
      }
      expect(code).toContain("e.button !== 0");
      expect(code).toContain("e.defaultPrevented");
      expect(code).toContain("<Link");
      expect(code).toContain("href=");
    });

    it(`${name}: duplicate navigation is blocked by a ref, not by the pending flag`, () => {
      const code = codeOnly(read(rel));
      expect(code).toContain("navLockRef");
      expect(code).toMatch(/if\s*\(\s*navLockRef\.current\s*\)/);
      expect(code).not.toMatch(/setTimeout\([^)]*navLock/);
      expect(code).toMatch(/if\s*\(!navPending\)\s*navLockRef\.current\s*=\s*false/);
    });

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

    it(`${name}: focus is moved to a persistent control before the panel unmounts`, () => {
      const code = codeOnly(read(rel));
      expect(code).toMatch(/\.focus\(\)/);
      expect(code).toContain("close()");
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

  it("creates no navigation provider or global route-progress surface", () => {
    for (const { rel } of SURFACES) {
      const code = codeOnly(read(rel));
      expect(code).not.toContain("createContext");
      expect(code).not.toContain("Provider");
    }
  });

  it("MobileMenu's Business destinations come from the shared list and no /business hub is revived (#666)", () => {
    const code = codeOnly(read(MOBILE_MENU));
    expect(code).toContain("BUSINESS_MENU_ITEMS");
    expect(code).not.toContain('"/business"');
  });

  it("GlobalSearch still closes AND clears its query", () => {
    const code = codeOnly(read(GLOBAL_SEARCH));
    expect(code).toMatch(/const close = \(\) => \{[\s\S]{0,120}setQuery\(""\)/);
  });

  it("MobileMenu still closes on every link tap, including the current page's", () => {
    const code = codeOnly(read(MOBILE_MENU));
    expect(code).not.toContain("onClick={close}\n              />");
    const navigateBody = code.slice(code.indexOf("function navigate"));
    expect(navigateBody.slice(0, 1200)).toContain("close()");
  });
});
