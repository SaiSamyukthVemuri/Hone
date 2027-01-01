// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://app.hone.example.com/"}
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import posthog from "posthog-js";
import { startPostHog } from "@/lib/analytics/posthog-browser";
import { saveBrowserChoice } from "@/lib/tracking-consent/browser-choice";
import { CONSENT_COOKIE } from "@/lib/tracking-consent/choice";

// Privacy Policy section 7 says Hone's cookies are for authentication, session
// and security only. posthog-js defaults to `persistence: "localStorage+cookie"`,
// which writes a 365-day `ph_<token>_posthog` cookie and localStorage on every
// page, clinical and token routes included; `before_send` drops the events
// there but not the storage. This runs the real instrumentation-client.ts on a
// clinical route, then the real PostHog start with a yes, and checks the browser
// holds nothing from PostHog afterwards.
// Browsers that ran the old default still hold that state, so the first test
// seeds it the way posthog-js wrote it and checks the next load removes it.
// The host has a parent domain so the SDK's cross-subdomain cookie
// (domain=.example.com here) is exercised. Zero network: fetch, XHR and
// sendBeacon are trapped.

vi.mock("@sentry/nextjs", () => ({
  init: vi.fn(),
  captureRouterTransitionStart: vi.fn(),
}));

const TOKEN = "phc_synthetic_storage_probe";
const CLINICAL_PATH = "/clients/6f1c2d3e-4a5b-4c6d-8e7f-90a1b2c3d4e5/sessions";

const LEGACY_COOKIE = `ph_${TOKEN}_posthog`;
const LEGACY_VALUE = encodeURIComponent(
  JSON.stringify({ $initial_person_info: { u: `https://app.hone.example.com${CLINICAL_PATH}` } }),
);
const PARENT_DOMAINS = [".app.hone.example.com", ".hone.example.com", ".example.com"];

const network: string[] = [];

function storageKeys(store: Storage): string[] {
  return Array.from({ length: store.length }, (_, i) => store.key(i) ?? "");
}

function cookieNames(): string[] {
  return document.cookie.split(";").map((c) => c.split("=")[0].trim()).filter(Boolean);
}

function clearBrowserState() {
  for (const name of cookieNames()) {
    document.cookie = `${name}=; Max-Age=0; path=/`;
    for (const domain of PARENT_DOMAINS) document.cookie = `${name}=; Max-Age=0; path=/; domain=${domain}`;
  }
  localStorage.clear();
  sessionStorage.clear();
}

beforeAll(() => {
  vi.stubEnv("NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN", TOKEN);
  vi.stubGlobal("fetch", (input: unknown) => {
    network.push(String(input));
    return Promise.reject(new Error("network egress is forbidden in this test"));
  });
  vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(function (this: XMLHttpRequest) {
    network.push("xhr");
  });
  Object.defineProperty(navigator, "sendBeacon", {
    configurable: true,
    value: (url: string) => {
      network.push(String(url));
      return true;
    },
  });
  window.history.replaceState({}, "", CLINICAL_PATH);
  clearBrowserState();
});

afterAll(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("PostHog writes nothing to browser storage", () => {
  it("clears the cookie and web storage the old default persistence left, and nothing else", async () => {
    document.cookie = `${LEGACY_COOKIE}=${LEGACY_VALUE}; path=/`;
    document.cookie = `${LEGACY_COOKIE}=${LEGACY_VALUE}; path=/; domain=.example.com`;
    document.cookie = "sb-synthetic-auth-token=keep; path=/";
    localStorage.setItem(LEGACY_COOKIE, decodeURIComponent(LEGACY_VALUE));
    localStorage.setItem("ph_debug", "true");
    localStorage.setItem("sb-synthetic-auth-token", "keep");
    sessionStorage.setItem(`ph_${TOKEN}_window_id`, '"0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b"');
    sessionStorage.setItem(`ph_${TOKEN}_primary_window_exists`, "true");
    sessionStorage.setItem("hone-synthetic-tab-state", "keep");
    expect(cookieNames().filter((n) => n === LEGACY_COOKIE)).toHaveLength(2);

    try {
      await import("@/instrumentation-client");

      expect(cookieNames()).toEqual(["sb-synthetic-auth-token"]);
      expect(storageKeys(localStorage)).toEqual(["sb-synthetic-auth-token"]);
      expect(storageKeys(sessionStorage)).toEqual(["hone-synthetic-tab-state"]);
    } finally {
      clearBrowserState();
    }
  });

  it("does not start without a yes: not on page load, not when asked", async () => {
    await import("@/instrumentation-client");
    await startPostHog();
    saveBrowserChoice([]);
    await startPostHog();
    expect(posthog.__loaded).toBe(false);
  });

  it("after a yes it runs and leaves only Hone's own choice in the browser", async () => {
    saveBrowserChoice(["analytics"]);
    await startPostHog();
    posthog.capture("$pageview");
    window.dispatchEvent(new Event("pagehide"));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(posthog.__loaded).toBe(true);
    expect(cookieNames()).toEqual([CONSENT_COOKIE]);
    expect(storageKeys(localStorage)).toEqual([]);
    expect(storageKeys(sessionStorage)).toEqual([]);
  });

  it("a withdrawn yes stops the running SDK at the next event and removes leftovers", () => {
    const beforeSend = posthog.config.before_send as (e: unknown) => unknown;
    window.history.replaceState({}, "", "/pricing");
    const event = { event: "$pageview", properties: { $current_url: "https://app.hone.example.com/pricing", $pathname: "/pricing" } };
    expect(beforeSend(structuredClone(event))).not.toBeNull();
    localStorage.setItem(LEGACY_COOKIE, "left");
    saveBrowserChoice([]);
    expect(beforeSend(structuredClone(event))).toBeNull();
    expect(storageKeys(localStorage)).toEqual([]);
    window.history.replaceState({}, "", CLINICAL_PATH);
  });

  it("NEGATIVE CONTROL: the SDK default persistence does write the ph_<token>_posthog cookie", () => {
    clearBrowserState();
    posthog.init(TOKEN, { api_host: "/ingest", advanced_disable_flags: true }, "default-persistence-control");

    expect(document.cookie).toContain(`ph_${TOKEN}_posthog=`);
    expect(storageKeys(localStorage)).toContain(`ph_${TOKEN}_posthog`);
    clearBrowserState();
  });

  it("no fetch or sendBeacon was attempted (XHR send is stubbed, so counted but inert)", () => {
    expect(network.filter((u) => u !== "xhr")).toEqual([]);
  });
});
