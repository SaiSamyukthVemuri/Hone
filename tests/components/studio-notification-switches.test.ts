// @vitest-environment jsdom
import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GENERIC_SAVE_FAILURE, type ActionResult } from "@/lib/actions/action-result";
import { leavePage, page, startAfter, takesNoTap } from "@/tests/helpers/slow-page";
import { EmailSettingsForm } from "@/app/(app)/settings/studio/EmailSettingsForm";
import { SmsSettingsForm } from "@/app/(app)/settings/studio/SmsSettingsForm";

import { WaitlistTextsSetting } from "@/components/waitlist/waitlist-texts-setting";

const { saveEmail, saveSms, saveWaitlist } = vi.hoisted(() => ({
  saveWaitlist: vi.fn<(data: FormData) => Promise<ActionResult>>(),
  saveEmail: vi.fn<(data: FormData) => Promise<ActionResult>>(),
  saveSms: vi.fn<(data: FormData) => Promise<ActionResult>>(),
}));
vi.mock("@/app/(app)/settings/waitlist/texts-actions", () => ({ setWaitlistTextsAction: saveWaitlist }));
vi.mock("@/app/(app)/settings/studio/actions", () => ({ setStudioEmailSettingsAction: saveEmail }));
vi.mock("@/app/(app)/settings/studio/sms-settings-actions", () => ({ setStudioSmsSettingsAction: saveSms }));

const email = {
  send_confirmation_emails: false, notify_practitioner_on_new_booking: false,
  send_24h_reminders: true, send_2h_reminders: false, send_intake_reminders: true,
  auto_mark_no_shows: true, send_no_show_followup: true, show_treatment_time_to_clients: false,
};
const sms = { send_confirmation_sms: false, send_24h_sms_reminders: false, send_2h_sms_reminders: true };
const switches = () => [...page().querySelectorAll<HTMLInputElement>('input[role="switch"]')];
const label = (box: HTMLInputElement) => document.getElementById(box.getAttribute("aria-labelledby")!)!.textContent;
const press = (box: HTMLInputElement) => act(async () => box.labels![0]!.click());
const status = () => page().querySelector('[role="status"]')?.textContent;
const alert = () => page().querySelector('[role="alert"]')?.textContent;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  saveEmail.mockReset();
  saveSms.mockReset();
  saveWaitlist.mockReset();
});
afterEach(async () => {
  await leavePage();
  vi.unstubAllGlobals();
});

it("labels all eight email switches and keeps the two unavailable no-show settings off", async () => {
  await startAfter(createElement(EmailSettingsForm, { initial: email }));
  expect(switches().map(label)).toEqual([
    "Send confirmation emails when appointments are booked", "Email me when a new booking is created",
    "Send 24-hour reminders", "Send 2-hour reminders", "Send intake form reminders",
    "Automatically mark no-shows", "Send follow-up email to no-shows", "Show treatment time to clients in emails",
  ]);
  const disabled = switches().filter((box) => box.disabled);
  expect(disabled.map(label)).toEqual(["Automatically mark no-shows", "Send follow-up email to no-shows"]);
  for (const box of disabled) {
    expect(box.checked).toBe(false);
    expect(document.getElementById(box.getAttribute("aria-describedby")!)?.textContent).toBeTruthy();
    await press(box);
  }
  expect(saveEmail).not.toHaveBeenCalled();
});

it("a failed waitlist text change returns to its saved value and can be tried again", async () => {
  saveWaitlist.mockResolvedValueOnce({ ok: false, error: "Try again." }).mockResolvedValueOnce({ ok: true });
  await startAfter(createElement(WaitlistTextsSetting, { initial: true }));
  const [box] = switches();
  expect(label(box)).toBe("Waitlist texts");
  await press(box);
  expect(box.checked).toBe(true);
  expect(alert()).toBe("Try again.");
  await press(box);
  expect(box.checked).toBe(false);
  expect(status()).toBe("Waitlist text settings saved.");
  expect(Object.fromEntries(saveWaitlist.mock.calls[1][0])).toEqual({ send_waitlist_invitation_sms: "false" });
});

describe.each([
  {
    name: "email", save: saveEmail, form: createElement(EmailSettingsForm, { initial: email }), saved: "Email settings saved.",
    payload: { ...email, send_confirmation_emails: true, auto_mark_no_shows: false, send_no_show_followup: false },
  },
  {
    name: "text message", save: saveSms, form: createElement(SmsSettingsForm, { initial: sms }), saved: "Text message settings saved.",
    payload: { ...sms, send_confirmation_sms: true },
  },
])("$name settings", ({ form, save, saved, payload }) => {
  it("a row press changes the switch at once, keeps focus, and sends only one request while saving", async () => {
    let finish!: (result: ActionResult) => void;
    save.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    await startAfter(form, () => {
      const first = switches()[0]!;
      expect(takesNoTap(first)).toBe(true);
      first.checked = true;
    });
    const [first, second] = switches();
    expect(first.checked).toBe(false);
    expect(takesNoTap(first)).toBe(false);
    first.focus();
    await press(first);
    expect(first.checked).toBe(true);
    expect(first.getAttribute("aria-busy")).toBe("true");
    expect(document.activeElement).toBe(first);
    expect(status()).toBe("Saving…");
    expect(second.disabled).toBe(true);
    await press(first);
    await press(second);
    const stillChecked = first.checked;
    await act(async () => finish({ ok: true }));
    expect(stillChecked).toBe(true);
    expect(save).toHaveBeenCalledOnce();
    expect(Object.fromEntries(save.mock.calls[0][0])).toEqual(
      Object.fromEntries(Object.entries(payload).map(([key, value]) => [key, String(value)])),
    );
    expect(status()).toBe(saved);
    expect(first.hasAttribute("aria-busy")).toBe(false);
    expect(second.disabled).toBe(false);
  });

  it.each(["refusal", "exception"])("a later %s keeps the earlier save and allows retry", async (failure) => {
    save.mockResolvedValue({ ok: true });
    await startAfter(form);
    const [first, second] = switches();
    await press(first);
    expect(status()).toBe(saved);
    if (failure === "refusal") save.mockResolvedValueOnce({ ok: false, error: "Please try again." });
    else save.mockRejectedValueOnce(new Error("internal detail"));
    await press(second);
    expect([first.checked, second.checked]).toEqual([true, false]);
    expect(alert()).toBe(failure === "refusal" ? "Please try again." : GENERIC_SAVE_FAILURE);
    expect(status()).toBeUndefined();
    await press(second);
    expect([first.checked, second.checked]).toEqual([true, true]);
    expect(alert()).toBeUndefined();
    expect(status()).toBe(saved);
  });
});
