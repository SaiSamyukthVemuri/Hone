import { readFileSync } from "node:fs";
import nodePath from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  readAreaOperationId,
  readAreaOperationIdAtMount,
  readAreaOperationIdFromLocation,
  syncAreaOperationParam,
  settledAreaOperationHref,
  clearAreaOperationParamIfOwned,
} from "@/lib/machines/area-operation";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";

const PATH = "/clients/c1/sessions/s1";

function installFakeWindow(search: string): { href: () => string } {
  let href = `http://localhost${PATH}${search ? `?${search}` : ""}`;
  (globalThis as { window?: unknown }).window = {
    get location() {
      return { href };
    },
    history: {
      state: { someRouterState: true },
      replaceState(_state: unknown, _title: string, next: string) {
        href = `http://localhost${next}`;
      },
    },
  };
  return { href: () => href };
}

afterEach(() => {
  delete (globalThis as { window?: unknown }).window;
});

describe("the mount read follows the address bar, not the router", () => {
  it("THE SEQUENCE FROM THE FAILING JOURNEY: a released key must not come back", () => {
    const bar = installFakeWindow(`area_op=${A}`);

    const routerParams = new URLSearchParams(`area_op=${A}`);
    expect(
      readAreaOperationIdAtMount(routerParams),
      "the mount did not resume the key the reload actually carried",
    ).toBe(A);

    syncAreaOperationParam(null);
    expect(bar.href()).toBe(`http://localhost${PATH}`);

    syncAreaOperationParam(B);
    expect(bar.href()).toBe(`http://localhost${PATH}?area_op=${B}`);
    syncAreaOperationParam(null);
    expect(bar.href()).toBe(`http://localhost${PATH}`);

    expect(
      readAreaOperationId(routerParams),
      "the fixture no longer models the staleness this test exists for",
    ).toBe(A);

    expect(
      readAreaOperationIdAtMount(routerParams),
      "the mount resumed a key that was released two writes ago, so every later Add re-asks about a save that is over",
    ).toBeNull();
  });

  it("and it resumes a key the address bar is genuinely still holding", () => {
    const bar = installFakeWindow("");
    syncAreaOperationParam(A);
    expect(bar.href()).toBe(`http://localhost${PATH}?area_op=${A}`);
    expect(
      readAreaOperationIdAtMount(new URLSearchParams("")),
      "an open save in the address bar was not resumed",
    ).toBe(A);
  });

  it("reads the address bar even when the router disagrees", () => {
    installFakeWindow(`area_op=${B}`);
    expect(readAreaOperationIdAtMount(new URLSearchParams(`area_op=${A}`))).toBe(
      B,
    );
  });

  it("keeps the address bar's other parameters, and leaves no bare ?", () => {
    const bar = installFakeWindow("tab=sessions");
    syncAreaOperationParam(A);
    expect(bar.href()).toBe(
      `http://localhost${PATH}?tab=sessions&area_op=${A}`,
    );
    syncAreaOperationParam(null);
    expect(bar.href()).toBe(`http://localhost${PATH}?tab=sessions`);
  });

  it("falls back to the ROUTER's params on the server, where there is no address bar", () => {
    expect((globalThis as { window?: unknown }).window).toBeUndefined();
    expect(readAreaOperationIdAtMount(new URLSearchParams(`area_op=${A}`))).toBe(
      A,
    );
    expect(readAreaOperationIdFromLocation()).toBeNull();
  });

  it("still refuses anything it did not mint, from the address bar too", () => {
    for (const search of [
      "area_op=not-a-uuid",
      "area_op=",
      `area_op=${A}&area_op=${B}`,
    ]) {
      installFakeWindow(search);
      expect(
        readAreaOperationIdFromLocation(),
        `${search} was honoured as an id we minted`,
      ).toBeNull();
      delete (globalThis as { window?: unknown }).window;
    }
  });
});

describe("and the form does not read this key through the router", () => {
  const FORM =
    "app/(app)/clients/[id]/sessions/[sessionId]/block-setup-form.tsx";
  const src = readFileSync(
    nodePath.resolve(__dirname, "../../..", FORM),
    "utf8",
  );
  const code = src
    .replace(/\/\/[^\n]*/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "");

  it("resolves the mount key through readAreaOperationIdAtMount", () => {
    expect(code, "the form no longer uses the mount helper").toMatch(
      /readAreaOperationIdAtMount\(/,
    );
  });

  it("and never passes the router's params to the plain reader", () => {
    expect(
      code,
      "the form reads the key from useSearchParams(), which reports the LAST NAVIGATION and not the address bar",
    ).not.toMatch(/readAreaOperationId\s*\(\s*searchParams/);
  });

  it("ANTI-VACUITY: the stripped source is still the form", () => {
    expect(code).toMatch(/useSearchParams\(\)/);
    expect(code.length).toBeGreaterThan(10_000);
  });
});

describe("positive claim recovery navigation", () => {
  it("refetches the clean destination even when refresh would restore the settled key", () => {
    const bar = installFakeWindow(`area_op=${A}`);
    let canonicalHref = `${PATH}?area_op=${A}`;
    const refresh = () => window.history.replaceState(window.history.state, "", canonicalHref);
    syncAreaOperationParam(null);
    refresh();
    expect(readAreaOperationIdFromLocation()).toBe(A);
    const destination = settledAreaOperationHref(A);
    expect(destination).toBe(PATH);
    expect(bar.href()).toContain(`area_op=${A}`);
    canonicalHref = destination!;
    refresh();
    expect(readAreaOperationIdFromLocation()).toBeNull();
    expect(readAreaOperationIdAtMount(new URLSearchParams(`area_op=${A}`))).toBeNull();
  });

  it("preserves unrelated repeated parameters and the chart anchor", () => {
    const bar = installFakeWindow(`tab=history&tag=a&area_op=${A}&tag=b#capture-2`);
    expect(settledAreaOperationHref(A)).toBe(`${PATH}?tab=history&tag=a&tag=b#capture-2`);
    expect(bar.href()).toContain(`area_op=${A}`);
  });

  it("does not retire a newer operation while the older claim read completes", () => {
    const bar = installFakeWindow(`tab=history&area_op=${A}`);
    syncAreaOperationParam(B);
    expect(settledAreaOperationHref(A)).toBe(`${PATH}?tab=history&area_op=${B}`);
    expect(readAreaOperationIdFromLocation()).toBe(B);
    expect(bar.href()).toContain(`area_op=${B}`);
  });

  it.each(["", "area_op=bad", `area_op=${A}&area_op=${B}`])(
    "preserves an absent or ambiguous current operation: %s", (search) => {
      installFakeWindow(search);
      expect(settledAreaOperationHref(A)).toBe(`${PATH}${search ? `?${search}` : ""}`);
    },
  );

  it("does not let an invalid settled identity clear a current valid key", () => {
    installFakeWindow(`area_op=${B}`);
    expect(settledAreaOperationHref("bad")).toBe(`${PATH}?area_op=${B}`);
  });

  it("cannot navigate outside the browser", () => {
    expect(settledAreaOperationHref(A)).toBeNull();
  });
});

describe("closing a settled or abandoned form only releases its own key", () => {
  it("A settles, B owns the URL, then closing A's saved banner keeps B", () => {
    installFakeWindow(`area_op=${A}`);
    syncAreaOperationParam(B);
    expect(settledAreaOperationHref(A)).toBe(`${PATH}?area_op=${B}`);
    clearAreaOperationParamIfOwned(A);
    expect(readAreaOperationIdFromLocation()).toBe(B);
  });

  it("ordinary abandonment clears its own create key and keeps other URL data", () => {
    const bar = installFakeWindow(`tab=history&area_op=${B}#capture-2`);
    clearAreaOperationParamIfOwned(B);
    expect(bar.href()).toBe(`http://localhost${PATH}?tab=history#capture-2`);
  });

  it("a settings-free form owns no key and cannot clear another operation", () => {
    installFakeWindow(`area_op=${B}`);
    clearAreaOperationParamIfOwned(null);
    expect(readAreaOperationIdFromLocation()).toBe(B);
  });
});
