// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({ studio: vi.fn(), waitlist: vi.fn() }));
vi.mock("@/app/(app)/settings/studio/sms-settings-actions", () => ({ setStudioSmsSettingsAction: calls.studio }));
vi.mock("@/app/(app)/settings/waitlist/texts-actions", () => ({ setWaitlistTextsAction: calls.waitlist }));
import { TextingSettingsCard, type CardStatus, type EmailSwitches, type TextSwitches } from "@/app/(app)/settings/integrations/text-messaging/TextingSettingsCard";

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
const EMAILS: EmailSwitches = { send_confirmation_emails: true, send_24h_reminders: true, send_2h_reminders: true };
const show = (status: CardStatus, initial: TextSwitches, emails = EMAILS) => act(async () => root.render(createElement(TextingSettingsCard, { status, number: NUMBER, initial, emails })));
const note = () => host.querySelector('[data-testid="texting-limit-note"]')?.textContent ?? null;
const toggle = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
const states = () => [...host.querySelectorAll("button")].map((b) => [b.getAttribute("aria-label"), b.getAttribute("aria-pressed")]);
const heading = () => host.querySelector("h3")!.textContent;
const press = (label: string) => act(async () => toggle(label).click());

describe("the texting settings card", () => {
  it("shows unsupported saved settings as off-only and never counts them as covered by the pilot", async () => {
    const pilot = {
      state: "accepted" as const, proof: "a".repeat(64), termsVersion: "us_sms_pilot_v1" as const,
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(), maxParts: 4,
      choices: { confirmations: false, reminder_24h: true, reminder_2h: false },
    };
    await act(async () => root.render(createElement(TextingSettingsCard, {
      status: "on", number: null, initial: { ...OFF, send_confirmation_sms: true, send_waitlist_invitation_sms: true },
      emails: EMAILS, pilot, studioId: "studio",
    })));
    expect(heading()).toBe("Sponsored texts are off");
    expect(toggle("2-hour reminders").disabled).toBe(true);
    expect(toggle("24-hour reminders").disabled).toBe(false);
    expect(host.textContent).toContain("Outside this sponsorship");
    await press("2-hour reminders");
    expect(calls.studio).not.toHaveBeenCalled();
    await press("Booking confirmations");
    await press("Waitlist notifications");
    expect(toggle("Booking confirmations").disabled).toBe(true);
    expect(toggle("Waitlist notifications").disabled).toBe(true);
    expect(Object.fromEntries(calls.studio.mock.calls[0]![0])).toEqual({ textingStudio: "studio", send_confirmation_sms: "false" });
    expect(Object.fromEntries(calls.waitlist.mock.calls[0]![0])).toEqual({ textingStudio: "studio", send_waitlist_invitation_sms: "false" });
    await press("24-hour reminders");
    expect(Object.fromEntries(calls.studio.mock.calls[1]![0])).toEqual({
      textingStudio: "studio", send_24h_sms_reminders: "true", pilotProof: pilot.proof,
    });
    expect(heading()).toBe("Sponsored text settings are on");
    await press("24-hour reminders");
    calls.studio.mockResolvedValueOnce({ ok: false, error: "Reload to review." });
    await press("24-hour reminders");
    expect(heading()).toBe("Sponsored texts are off");
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Reload");
    expect(host.innerHTML).not.toContain(pilot.proof);
  });
  it("shows each toggle from the stored value and nothing pre-enabled", async () => {
    await show("on", SOME);
    expect(states()).toEqual([["Booking confirmations", "true"], ["24-hour reminders", "false"], ["2-hour reminders", "true"], ["Waitlist notifications", "false"]]);
    expect(host.textContent).toContain("Sending number(416) 555-0100");
  });
  it.each<[CardStatus, TextSwitches, string, boolean]>([
    ["on", SOME, "Texting enabled", true],
    ["on", OFF, "All texts are off", false],
    ["not_live", SOME, "Texting isn't live yet", false],
    ["limit_day", SOME, "Today's limit of texts is reached", false],
    ["limit_month", SOME, "This month's limit of texts is reached", false],
    ["paused", SOME, "Texting is paused. Contact Hone support.", false],
    ["suspended", SOME, "Your number can't send texts right now. Hone is looking into it.", false],
    ["unreadable", SOME, "Texting couldn't be checked. Reload to try again.", false],
  ])("%s: heading and check tell the truth", async (status, initial, text, check) => {
    await show(status, initial);
    expect(heading()).toBe(text);
    expect(host.querySelector("[data-step-check]") !== null).toBe(check);
  });
  it("at a limit, a studio that also emails reads that its emails go on", async () => {
    await show("limit_day", SOME, { ...EMAILS, send_24h_reminders: false });
    expect(note()).toBe("Hone has been told. Emails still go out. Texts start again by tomorrow.");
    await show("limit_month", SOME);
    expect(note()).toBe("Hone has been told. Emails still go out. Contact Hone support to raise the limit.");
  });
  it("at a limit, a studio that only texts reads what is not sent and what to do", async () => {
    await show("limit_day", SOME, { ...EMAILS, send_confirmation_emails: false, send_2h_reminders: false });
    expect(note()).toBe("Hone has been told. You send these only as texts, so they are not sent now: booking confirmations, 2-hour reminders. Turn on email for them too, and they go out by email. Texts start again by tomorrow.");
  });
  it("without a limit there is no such note", async () => {
    for (const status of ["on", "not_live", "paused"] as const) {
      await show(status, SOME, { ...EMAILS, send_confirmation_emails: false });
      expect(note()).toBeNull();
    }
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

describe("withdrawal during a texting hold", () => {
  it("an owner can always switch an existing choice off and cannot reactivate one", async () => {
    await act(async () => root.render(createElement(TextingSettingsCard, {
      status: "closed", number: null, initial: { ...SOME, send_waitlist_invitation_sms: true }, emails: EMAILS, offOnly: true, shared: true,
    })));
    expect(toggle("24-hour reminders").disabled).toBe(true);
    await press("24-hour reminders");
    expect(calls.studio).not.toHaveBeenCalled();
    await press("Booking confirmations");
    expect(toggle("Booking confirmations").disabled).toBe(true);
    expect(Object.fromEntries(calls.studio.mock.calls[0][0])).toEqual({ send_confirmation_sms: "false" });
    await press("Booking confirmations");
    expect(calls.studio).toHaveBeenCalledTimes(1);
    await press("Waitlist notifications");
    expect(toggle("Waitlist notifications").disabled).toBe(true);
    expect(Object.fromEntries(calls.waitlist.mock.calls[0][0])).toEqual({ send_waitlist_invitation_sms: "false" });
  });
});
