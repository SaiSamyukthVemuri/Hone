// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://hone.example.com/pricing"}
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import posthog from "posthog-js";
import { startPostHog } from "@/lib/analytics/posthog-browser";
import { saveBrowserChoice } from "@/lib/tracking-consent/browser-choice";

// The real library with its network trapped, before it loads because it keeps the
// fetch it finds then. It can hold events back for three
// seconds, and an event that waits would still leave after the yes is withdrawn.
const sent = vi.hoisted(() => {
  const seen: string[] = [];
  const note = (url: unknown) => seen.push(new URL(String(url), window.location.href).pathname);
  vi.stubGlobal("fetch", async (url: unknown) => { note(url); return new Response("{}", { status: 200 }); });
  Object.defineProperty(navigator, "sendBeacon", { configurable: true, value: (url: string) => { note(url); return true; } });
  return seen;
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
