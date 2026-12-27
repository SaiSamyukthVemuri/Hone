// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://app.hone.example.com/"}
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CookiePreferencesButton, GPC_NOTE, PrivacyNotice } from "@/app/_components/PrivacyNotice";
import { SafeAnalytics } from "@/app/_components/SafeAnalytics";
import { PrivacyChoiceCard } from "@/app/(app)/settings/profile/PrivacyChoiceCard";
import { trackPublicEvent } from "@/lib/analytics/public-event";
import { browserMayRun } from "@/lib/tracking-consent/browser-choice";
import { CONSENT_COOKIE, encodeChoice } from "@/lib/tracking-consent/choice";

const { track, startPostHog } = vi.hoisted(() => ({ track: vi.fn(), startPostHog: vi.fn(async () => {}) }));
vi.mock("@vercel/analytics", () => ({ track }));
type Send = (event: { url: string }) => unknown;
const vercel: { send?: Send } = {};
vi.mock("@vercel/analytics/next", () => ({ Analytics: ({ beforeSend }: { beforeSend: Send }) => { vercel.send = beforeSend; return createElement("i", { "data-tool": "analytics" }); } }));
vi.mock("@vercel/speed-insights/next", () => ({ SpeedInsights: () => createElement("i", { "data-tool": "speed" }) }));
vi.mock("@/lib/analytics/posthog-browser", () => ({ startPostHog }));

let root: Root;
let host: HTMLElement;
const notice = () => host.querySelector<HTMLElement>('[data-testid="privacy-notice"]');
const button = (name: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === name)!;
const press = (name: string) => act(async () => button(name).click());
const switchNamed = (name: string) => [...host.querySelectorAll<HTMLInputElement>('input[role="switch"]')].find((i) => i.closest("label")?.textContent?.startsWith(name))!;
const tools = () => host.querySelectorAll("[data-tool]").length;
const store = (value: string) => { document.cookie = `${CONSENT_COOKIE}=${value}; path=/`; };

async function show(...children: Parameters<typeof createElement>[0][]) {
  await act(async () => root.render(createElement("div", null, ...children.map((c, i) => createElement(c, { key: i })))));
}
const page = () => show(PrivacyNotice, SafeAnalytics, CookiePreferencesButton);

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  document.cookie = `${CONSENT_COOKIE}=; Max-Age=0; path=/`;
  Object.defineProperty(navigator, "globalPrivacyControl", { configurable: true, value: undefined });
  track.mockClear();
  startPostHog.mockClear();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("the privacy notice", () => {
  it("a first visit asks, and no optional tool runs before an answer", async () => {
    await page();
    expect(notice()!.textContent).toContain("Your privacy matters");
    expect(notice()!.querySelector('a[href="/privacy"]')).not.toBeNull();
    expect(tools()).toBe(0);
    expect(startPostHog).not.toHaveBeenCalled();
    trackPublicEvent("demo");
    expect(track).not.toHaveBeenCalled();
  });
  it("yes and no look the same, and the page keeps the focus and stays usable", async () => {
    await page();
    expect(button("Accept analytics").className).toBe(button("Essential only").className);
    expect(notice()!.contains(document.activeElement)).toBe(false);
    expect(notice()!.getAttribute("aria-modal")).toBeNull();
  });
  it("Accept analytics starts the tools, and a returning visitor is not asked again", async () => {
    await page();
    await press("Accept analytics");
    expect(notice()).toBeNull();
    expect(tools()).toBe(2);
    expect(startPostHog).toHaveBeenCalled();
    trackPublicEvent("demo");
    expect(track).toHaveBeenCalledWith("demo");
    await act(async () => root.unmount());
    root = createRoot(host);
    await page();
    expect(notice()).toBeNull();
  });
  it("Essential only runs nothing and is remembered", async () => {
    await page();
    await press("Essential only");
    expect(notice()).toBeNull();
    expect(tools()).toBe(0);
    expect(document.cookie).toContain(CONSENT_COOKIE);
  });
  it("Cancel is a button of its own, so it does not fade over from the dark Accept button", async () => {
    await page();
    const accept = button("Accept analytics");
    await press("Manage preferences");
    expect(button("Cancel")).not.toBe(accept);
  });
  it("preferences start with analytics off; saving them unchanged is a no", async () => {
    await page();
    await press("Manage preferences");
    expect(document.activeElement?.textContent).toBe("Cookie preferences");
    expect(switchNamed("Essential").checked).toBe(true);
    expect(switchNamed("Essential").disabled).toBe(true);
    expect(switchNamed("Analytics").checked).toBe(false);
    await press("Save choice");
    expect(browserMayRun("analytics")).toBe(false);
    expect(notice()).toBeNull();
  });
  it("the footer link opens the choice again, and withdrawing stops the tools at once", async () => {
    store(encodeChoice(["analytics"], new Date()));
    await page();
    expect(tools()).toBe(2);
    button("Cookie preferences").focus();
    await press("Cookie preferences");
    expect(switchNamed("Analytics").checked).toBe(true);
    await act(async () => switchNamed("Analytics").click());
    await press("Save choice");
    expect(tools()).toBe(0);
    trackPublicEvent("demo");
    expect(track).not.toHaveBeenCalled();
    expect(document.activeElement?.textContent).toBe("Cookie preferences");
  });
  it("a loaded page tool sends from the public website only, also after the visitor moves on", async () => {
    store(encodeChoice(["analytics"], new Date()));
    window.history.replaceState({}, "", "/pricing");
    await page();
    const event = { url: "https://app.hone.example.com/pricing" };
    expect(vercel.send!(event)).toEqual(event);
    for (const path of ["/signup", "/book/glow", "/portal", "/dashboard"]) {
      window.history.replaceState({}, "", path);
      expect(vercel.send!(event), path).toBeNull();
    }
    window.history.replaceState({}, "", "/pricing");
    store(encodeChoice([], new Date()));
    expect(vercel.send!(event)).toBeNull();
    window.history.replaceState({}, "", "/");
  });
  it("Escape closes the preferences without an answer", async () => {
    await page();
    await press("Manage preferences");
    await act(async () => { notice()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(notice()!.textContent).toContain("Your privacy matters");
    expect(document.cookie).not.toContain(CONSENT_COOKIE);
  });
  it.each(["broken", encodeChoice(["analytics"], new Date(Date.now() - 181 * 86_400_000))])("an expired or invalid answer is asked again: %s", async (value) => {
    store(value);
    await page();
    expect(notice()).not.toBeNull();
    expect(tools()).toBe(0);
  });
  it("Global Privacy Control means no, without asking, and the preferences say why", async () => {
    Object.defineProperty(navigator, "globalPrivacyControl", { configurable: true, value: true });
    store(encodeChoice(["analytics"], new Date()));
    await page();
    expect(notice()).toBeNull();
    expect(tools()).toBe(0);
    await press("Cookie preferences");
    expect(notice()!.textContent).toContain(GPC_NOTE);
    expect(switchNamed("Analytics").disabled).toBe(true);
  });
});

describe("the switch in the account settings", () => {
  it("is off for staff who never answered, and can be turned on and off", async () => {
    await show(PrivacyChoiceCard);
    const input = switchNamed("Share usage analytics");
    expect(input.checked).toBe(false);
    await act(async () => input.click());
    expect(browserMayRun("analytics")).toBe(true);
    expect(input.checked).toBe(true);
    await act(async () => input.click());
    expect(browserMayRun("analytics")).toBe(false);
  });
});
