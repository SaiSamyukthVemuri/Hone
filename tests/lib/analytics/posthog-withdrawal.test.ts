// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://hone.example.com/pricing"}
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import posthog from "posthog-js";
import { startPostHog } from "@/lib/analytics/posthog-browser";
import { saveBrowserChoice } from "@/lib/tracking-consent/browser-choice";

// The real library with its network trapped, before it loads because it keeps the
// fetch it finds then. It can hold events back for three
// seconds, and an event that waits would still leave after the yes is withdrawn.
const { sent, network } = vi.hoisted(() => {
  const seen: string[] = [];
  const state = { down: false };
  const note = (url: unknown) => seen.push(new URL(String(url), window.location.href).pathname);
  vi.stubGlobal("fetch", async (url: unknown, init?: RequestInit) => {
    // As in a browser: with an aborted signal no request is made.
    init?.signal?.throwIfAborted();
    note(url);
    if (state.down) throw new TypeError("Failed to fetch");
    return new Response("{}", { status: 200 });
  });
  Object.defineProperty(navigator, "sendBeacon", { configurable: true, value: (url: string) => { note(url); return true; } });
  return { sent: seen, network: state };
});

beforeAll(() => {
  vi.stubEnv("NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN", "phc_synthetic_withdrawal");
});
afterAll(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("nothing waits for later, so nothing leaves after a withdrawn yes", async () => {
  saveBrowserChoice(["analytics"]);
  await startPostHog();
  posthog.capture("$pageview");
  await vi.waitFor(() => expect(sent).toContain("/ingest/e/"));
  posthog.capture("$pageview");
  saveBrowserChoice([]);
  await new Promise((resolve) => setTimeout(resolve, 50));
  sent.length = 0;
  posthog.capture("$pageview");
  window.dispatchEvent(new Event("pagehide"));
  await new Promise((resolve) => setTimeout(resolve, 3_500));
  expect(sent).toEqual([]);
}, 15_000);

// The library packs an event outside the clock that the test moves.
const realTimeout = globalThis.setTimeout;
const inRealTime = () => new Promise((resolve) => realTimeout(resolve, 200));

it("a request that failed on the network is not repeated after a withdrawn yes", async () => {
  vi.useFakeTimers();
  const repeatsAfter = async (choice: readonly "analytics"[]) => {
    saveBrowserChoice(["analytics"]);
    network.down = true;
    sent.length = 0;
    posthog.capture("$pageview");
    await vi.waitFor(() => expect(sent).toEqual(["/ingest/e/"]));
    await inRealTime();
    saveBrowserChoice(choice);
    network.down = false;
    sent.length = 0;
    await vi.advanceTimersByTimeAsync(3_600_000);
    window.dispatchEvent(new Event("online"));
    window.dispatchEvent(new Event("pagehide"));
    await inRealTime();
    return sent.length;
  };
  try {
    await startPostHog();
    expect(await repeatsAfter([])).toBe(0);
    expect(await repeatsAfter(["analytics"])).toBeGreaterThan(0);
  } finally {
    vi.useRealTimers();
  }
});
