// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({ studio: vi.fn(), waitlist: vi.fn() }));
vi.mock("@/app/(app)/settings/studio/sms-settings-actions", () => ({ setStudioSmsSettingsAction: calls.studio }));
vi.mock("@/app/(app)/settings/waitlist/texts-actions", () => ({ setWaitlistTextsAction: calls.waitlist }));
import { TextingSettingsCard, type CardStatus, type TextSwitches } from "@/app/(app)/settings/integrations/text-messaging/TextingSettingsCard";

const NUMBER = { kind: "shared", phone: "+14165550100" } as const;
const OFF: TextSwitches = { send_confirmation_sms: false, send_24h_sms_reminders: false, send_2h_sms_reminders: false, send_waitlist_invitation_sms: false };
const SOME: TextSwitches = { ...OFF, send_confirmation_sms: true, send_2h_sms_reminders: true };
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const c of Object.values(calls)) c.mockReset().mockResolvedValue({ ok: true });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
const show = (status: CardStatus, initial: TextSwitches) => act(async () => root.render(createElement(TextingSettingsCard, { status, number: NUMBER, initial })));
const toggle = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
const states = () => [...host.querySelectorAll("button")].map((b) => [b.getAttribute("aria-label"), b.getAttribute("aria-pressed")]);
const heading = () => host.querySelector("h3")!.textContent;
const press = (label: string) => act(async () => toggle(label).click());

describe("the texting settings card", () => {
  it("shows each toggle from the stored value and nothing pre-enabled", async () => {
    await show("on", SOME);
    expect(states()).toEqual([["Booking confirmations", "true"], ["24-hour reminders", "false"], ["2-hour reminders", "true"], ["Waitlist notifications", "false"]]);
    expect(host.textContent).toContain("Sending number(416) 555-0100");
  });
  it.each<[CardStatus, TextSwitches, string, boolean]>([
    ["on", SOME, "Texting enabled", true],
    ["test_site", SOME, "Texting enabled", true],
    ["on", OFF, "All texts are off", false],
    ["not_live", SOME, "Texting isn't live yet", false],
    ["limit_day", SOME, "Today's limit of texts is reached. Emails still go out, and texts start again by tomorrow.", false],
    ["limit_month", SOME, "This month's limit of texts is reached. Emails still go out. Contact Hone support to raise it.", false],
    ["paused", SOME, "Texting is paused. Contact Hone support.", false],
    ["suspended", SOME, "Your number can't send texts right now. Hone is looking into it.", false],
    ["unreadable", SOME, "Texting couldn't be checked. Reload to try again.", false],
  ])("%s: heading and check tell the truth", async (status, initial, text, check) => {
    await show(status, initial);
    expect(heading()).toBe(text);
    expect(host.querySelector("[data-step-check]") !== null).toBe(check);
    expect(host.textContent!.includes("Test site")).toBe(status === "test_site");
  });
  it("saves at once, and sends only the switch that was pressed", async () => {
    await show("on", SOME);
    await press("24-hour reminders");
    expect(Object.fromEntries(calls.studio.mock.calls[0]![0] as FormData)).toEqual({ send_24h_sms_reminders: "true" });
    await press("Waitlist notifications");
    expect(Object.fromEntries(calls.waitlist.mock.calls[0]![0] as FormData)).toEqual({ send_waitlist_invitation_sms: "true" });
    expect(calls.studio).toHaveBeenCalledTimes(1);
  });
  it("says on the page which switch changed and to what, and nothing before it saved", async () => {
    await show("on", SOME);
    const status = host.querySelector('[role="status"]')!;
    expect(status.classList.contains("sr-only")).toBe(false);
    const said = () => status.textContent;
    expect(said()).toBe("");
    await press("24-hour reminders");
    expect(said()).toBe("24-hour reminders on. Saved.");
    await press("24-hour reminders");
    expect(said()).toBe("24-hour reminders off. Saved.");
    calls.studio.mockResolvedValue({ ok: false, error: "No." });
    await press("24-hour reminders");
    expect(said()).toBe("");
  });
  it.each([
    ["refused", () => calls.studio.mockResolvedValue({ ok: false, error: "Could not save settings. Please try again." }), "Could not save settings. Please try again."],
    ["lost", () => calls.studio.mockRejectedValue(new Error("offline")), "That didn't save. Try again."],
  ])("a save that is %s puts the toggle back and says so", async (_name, fail, message) => {
    fail();
    await show("on", { ...OFF, send_confirmation_sms: true });
    await press("Booking confirmations");
    expect(toggle("Booking confirmations").getAttribute("aria-pressed")).toBe("true");
    expect(heading()).toBe("Texting enabled");
    expect(host.querySelector('[role="alert"]')!.textContent).toBe(message);
  });
});
