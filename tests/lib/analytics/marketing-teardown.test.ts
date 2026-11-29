// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// HON-124 item 6, soft navigation. A visitor who lands on a marketing page and moves into the app WITHOUT a page load must end with
// PostHog opted out and its id reset, the injected Vercel scripts removed, and nothing a surviving script sends leaving the app.

// The mock reproduces the pinned SDK's consent behaviour (posthog-js 1.404.1): reset() calls consent.reset(), which clears the opt-out flag.
const posthog = vi.hoisted(() => {
  const state = { optedOut: false };
  return {
    state,
    init: vi.fn(),
    opt_out_capturing: vi.fn(() => { state.optedOut = true; }),
    opt_in_capturing: vi.fn(() => { state.optedOut = false; }),
    has_opted_out_capturing: vi.fn(() => state.optedOut),
    reset: vi.fn(() => { state.optedOut = false; }),
  };
});
vi.mock("posthog-js", () => ({ default: posthog }));

function at(pathname: string) {
  window.history.pushState({}, "", pathname);
}

describe("leaving the marketing surface by a client-side navigation", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN", "phc_synthetic_token");
    for (const fn of Object.values(posthog)) if (typeof fn === "function") (fn as ReturnType<typeof vi.fn>).mockClear();
    posthog.state.optedOut = false;
    document.head.innerHTML = "";
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("PostHog: started on a marketing page, then opted out and reset after the move into the app", async () => {
    at("/");
    const { initMarketingPostHog } = await import("@/lib/analytics/posthog-browser");
    const { teardownOffMarketing } = await import("@/lib/analytics/marketing-teardown");
    await initMarketingPostHog();
    expect(posthog.init).toHaveBeenCalledTimes(1);

    at("/dashboard");
    teardownOffMarketing();
    await vi.waitFor(() => expect(posthog.reset).toHaveBeenCalledTimes(1));
    expect(posthog.opt_out_capturing).toHaveBeenCalledTimes(1);
    expect(posthog.reset, "the device id is dropped too").toHaveBeenCalledWith(true);
  });

  it("PostHog: capture is OFF after the teardown (reset runs before the opt-out, because reset clears the flag)", async () => {
    at("/");
    const { initMarketingPostHog } = await import("@/lib/analytics/posthog-browser");
    const { teardownOffMarketing } = await import("@/lib/analytics/marketing-teardown");
    await initMarketingPostHog();
    at("/dashboard");
    teardownOffMarketing();
    await vi.waitFor(() => expect(posthog.opt_out_capturing).toHaveBeenCalled());
    expect(posthog.state.optedOut, "opted out at the end").toBe(true);
    expect(posthog.reset.mock.invocationCallOrder[0], "reset before opt-out").toBeLessThan(posthog.opt_out_capturing.mock.invocationCallOrder[0]);
  });

  it("PostHog: a full page load back onto a marketing route turns capture back on (the stored opt-out is cleared at init)", async () => {
    posthog.state.optedOut = true; // the flag a previous teardown stored, read by the fresh page's SDK
    at("/pricing");
    const { initMarketingPostHog } = await import("@/lib/analytics/posthog-browser");
    await initMarketingPostHog();
    expect(posthog.init).toHaveBeenCalledTimes(1);
    expect(posthog.opt_in_capturing).toHaveBeenCalledWith({ captureEventName: false });
    expect(posthog.state.optedOut).toBe(false);
  });

  it("PostHog: its ph_* storage and cookies are deleted after the reset, and nothing else is", async () => {
    at("/");
    const { initMarketingPostHog } = await import("@/lib/analytics/posthog-browser");
    const { teardownOffMarketing } = await import("@/lib/analytics/marketing-teardown");
    await initMarketingPostHog();
    localStorage.setItem("ph_phc_x_posthog", "{}");
    sessionStorage.setItem("ph_phc_x_primary_window_exists", "true");
    localStorage.setItem("__ph_opt_in_out_phc_x", "0");
    localStorage.setItem("hone_theme", "dark");
    document.cookie = "ph_phc_x_posthog=abc; path=/";
    document.cookie = "other=1; path=/";
    at("/dashboard");
    teardownOffMarketing();
    await vi.waitFor(() => expect(posthog.reset).toHaveBeenCalled());
    expect(localStorage.getItem("ph_phc_x_posthog")).toBeNull();
    expect(sessionStorage.getItem("ph_phc_x_primary_window_exists")).toBeNull();
    expect(document.cookie).not.toContain("ph_phc_x_posthog");
    expect(document.cookie, "unrelated cookies are untouched").toContain("other=1");
    expect(localStorage.getItem("hone_theme"), "unrelated storage is untouched").toBe("dark");
    expect(localStorage.getItem("__ph_opt_in_out_phc_x"), "the opt-out flag stays, so capture stays off").toBe("0");
  });

  it("negative control: still on a marketing page, nothing is torn down", async () => {
    at("/pricing");
    const { initMarketingPostHog } = await import("@/lib/analytics/posthog-browser");
    const { teardownOffMarketing } = await import("@/lib/analytics/marketing-teardown");
    await initMarketingPostHog();
    teardownOffMarketing();
    await new Promise((r) => setTimeout(r, 20));
    expect(posthog.opt_out_capturing).not.toHaveBeenCalled();
    expect(posthog.reset).not.toHaveBeenCalled();
  });

  it("PostHog: returning to a marketing page opts capture back in", async () => {
    at("/");
    const { initMarketingPostHog } = await import("@/lib/analytics/posthog-browser");
    await initMarketingPostHog();
    posthog.has_opted_out_capturing.mockReturnValue(true);
    at("/pricing");
    await initMarketingPostHog();
    expect(posthog.init).toHaveBeenCalledTimes(1);
    expect(posthog.opt_in_capturing).toHaveBeenCalledTimes(1);
  });

  it("with no token (local and CI lanes) the teardown is a safe no-op", async () => {
    vi.stubEnv("NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN", "");
    at("/");
    const { initMarketingPostHog } = await import("@/lib/analytics/posthog-browser");
    const { teardownOffMarketing } = await import("@/lib/analytics/marketing-teardown");
    await initMarketingPostHog();
    at("/dashboard");
    expect(() => teardownOffMarketing()).not.toThrow();
    await new Promise((r) => setTimeout(r, 20));
    expect(posthog.reset).not.toHaveBeenCalled();
  });

  it("Vercel: both injected scripts are removed and the queues go quiet", async () => {
    for (const src of ["/_vercel/insights/script.js", "/_vercel/speed-insights/script.js", "/unrelated.js"]) {
      const s = document.createElement("script");
      s.src = src;
      document.head.appendChild(s);
    }
    Object.assign(window, { va: vi.fn(), vaq: [["x"]], vam: "production", si: vi.fn(), siq: [] });
    at("/dashboard");
    const { teardownOffMarketing } = await import("@/lib/analytics/marketing-teardown");
    teardownOffMarketing();
    expect(document.head.querySelectorAll('script[src*="/_vercel/"]')).toHaveLength(0);
    expect(document.head.querySelectorAll('script[src="/unrelated.js"]')).toHaveLength(1);
    // Deleted, not stubbed: the package's queue initialiser is `if (window.va) return;`, so a stub would break re-injection on return to a marketing page.
    const w = window as unknown as Record<string, unknown>;
    for (const key of ["va", "vaq", "vam", "si", "siq"]) expect(key in w, `window.${key} is gone`).toBe(false);
  });

  it("Vercel: an event an already-running script still sends is dropped off the marketing surface and redacted on it", async () => {
    const { marketingOnlyVercelEvent } = await import("@/lib/analytics/marketing-teardown");
    at("/clients/0d9c8c1e-3d2b-4c1e-9a8f-1234567890ab");
    expect(marketingOnlyVercelEvent({ url: "https://hone.test/clients/0d9c8c1e-3d2b-4c1e-9a8f-1234567890ab" })).toBeNull();
    at("/book/some-studio");
    expect(marketingOnlyVercelEvent({ url: "https://hone.test/book/some-studio" })).toBeNull();
    at("/pricing");
    expect(marketingOnlyVercelEvent({ url: "https://hone.test/pricing?utm_source=x&email=a@b.c" })?.url).toBe("https://hone.test/pricing?utm_source=x");
  });
});
