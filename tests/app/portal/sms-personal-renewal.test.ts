// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PortalNotifications } from "@/app/portal/PortalNotifications";
import { renewAppointmentTexts } from "@/app/portal/sms-renewal-actions";
import { getReminderOptions } from "@/lib/portal/reminder-options";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { appointmentSmsConsentText, smsConsentWording } from "@/lib/sms/appointment-sms-copy";

const f = vi.hoisted(() => ({
  scope: vi.fn(), preferences: vi.fn(), identity: vi.fn(),
  session: vi.fn(), client: vi.fn(), read: vi.fn(), write: vi.fn(), sender: vi.fn(), wording: vi.fn(),
  suppression: vi.fn(), select: vi.fn(), filters: vi.fn(), preference: vi.fn(), after: vi.fn(), rpc: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/sms/client-sms-scope", () => ({ readClientSmsScope: f.scope }));
vi.mock("next/server", () => ({ after: f.after }));
vi.mock("@/lib/portal/session", () => ({ requirePortalSessionForAction: f.session }));
vi.mock("@/app/portal/notification-actions", () => ({ saveReminderChoice: f.preference }));
vi.mock("@/lib/portal/reminder-preferences", () => ({
  loadReminderChoiceState: f.preferences,
}));
vi.mock("@/lib/sms/personal-renewal", () => ({ readPersonalRenewal: f.read, confirmPersonalRenewal: f.write }));
vi.mock("@/lib/sms/phone-suppression-lookup", () => ({ lookupPhoneWideSuppression: f.suppression }));
vi.mock("@/lib/sms/shared-number-hold", () => ({ smsWordingShown: f.wording }));
vi.mock("@/lib/sms/studio-display-name", () => ({ resolveStudioSmsName: async () => "Example Studio" }));
vi.mock("@/lib/sms/studio-sender", () => ({
  resolveStudioSmsSender: f.sender,
  smsDestinationScope: () => new Set(["CA"]),
}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    rpc: f.rpc,
    from(table: string) {
      const q = {
        eq: (key: string, value: string) => { f.filters(table, key, value); return q; },
        is: () => q,
        select: (columns: string) => { f.select(table, columns); return q; },
        maybeSingle: async () => ({
          data: table === "clients" ? f.client() : table === "studio_sms_identities" ? f.identity()
            : { name: "Example Studio", send_24h_sms_reminders: true },
          error: null,
        }),
      };
      return q;
    },
  }),
}));

const session = { id: "session-on-file", clientId: "scope-client", studioId: "scope-studio", expiresAt: "2030-01-01" };
const client = {
  phone: "+1 (416) 555-0112", email: "  Example@harness.local  ", sms_consent_at: "2026-10-12",
  sms_opted_out_at: null, sms_opt_out_source: null, archived_at: null,
};
const text = appointmentSmsConsentText("Example Studio");
const sender = { ok: true, source: "studio", account: { owner: "hone" }, senderE164: "+14165550115" };
const options = () => getReminderOptions(createAdminClient(), session.studioId, session.clientId, session);
async function proof() {
  const view = await options();
  expect(view?.renewal).toBeTruthy();
  return view!.renewal!.proof;
}

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLElement;
let root: Root;
beforeEach(() => {
  vi.resetAllMocks();
  f.scope.mockResolvedValue("ordinary");
  f.identity.mockReturnValue({ sms_display_name: "Example Studio", sms_help_contact: "help@example.test" });
  f.preferences.mockResolvedValue({ kind: "ok", choices: { sms_24h: false, sms_2h: true }, savedSms: ["sms_2h"] });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  f.session.mockResolvedValue({ ok: true, session });
  f.client.mockReturnValue(client);
  f.read.mockResolvedValue({ revision: "contact-revision" });
  f.write.mockResolvedValue(true);
  f.sender.mockResolvedValue(sender);
  f.wording.mockResolvedValue({ offered: true, consent: text });
  f.suppression.mockResolvedValue({ ok: true, suppressed: false });
  f.rpc.mockResolvedValue({ data: "", error: null });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("a signed-in client personally renews appointment texts", () => {
  it("binds the current subset to its own receipt without granting reminder choices", async () => {
    const grant = { confirmations: true, reminder_24h: false, reminder_2h: false };
    f.scope.mockResolvedValue(grant);
    const view = await options();
    expect(view?.offered).toMatchObject({ sms_24h: false, sms_2h: false });
    const first = view!.renewal!.proof;
    const page = await PortalNotifications({ session });
    act(() => root.render(page));
    const panel = host.querySelector('[data-testid="portal-sms-renewal"]')!;
    expect(panel.textContent).toContain("This studio currently offers only booking confirmations by text.");
    expect(panel.textContent).toContain("I agree to receive only booking confirmations by text from Example Studio through Hone.");
    expect(panel.textContent).not.toContain(text.label);
    expect(panel.querySelector<HTMLInputElement>("input")!.checked).toBe(false);
    expect(host.querySelector('[data-reminder="sms_24h"]')).toBeNull();
    f.scope.mockResolvedValue({ ...grant, confirmations: false, reminder_24h: true });
    expect((await renewAppointmentTexts(first, true)).ok).toBe(false);
    expect(f.write).not.toHaveBeenCalled();
    const updated = (await options())!.renewal!;
    const fresh = updated.proof;
    expect(fresh).not.toBe(first);
    expect(await renewAppointmentTexts(fresh, true)).toEqual({ ok: true });
    expect(f.write).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      wordingVersion: "appointment_sms_pilot_v1_2", wordingText: smsConsentWording(updated.text),
    }));
    expect(smsConsentWording(updated.text)).toContain("I agree to receive only 24-hour reminders by text from Example Studio through Hone.");
    expect(f.preference).not.toHaveBeenCalled();
  });

  it("allows only withdrawal of an inherited preference backed by an older personal interval", async () => {
    f.preferences.mockResolvedValue({ kind: "ok", choices: { sms_24h: true, sms_2h: true }, savedSms: [] });
    f.scope.mockResolvedValue({ confirmations: true, reminder_24h: false, reminder_2h: false });
    f.rpc.mockResolvedValue({ data: "appointment_sms_pilot_v1_4", error: null });
    f.read.mockResolvedValue(null);
    f.preference.mockResolvedValue({ ok: true });
    const page = await PortalNotifications({ session });
    await act(async () => root.render(page));
    expect(host.querySelector('[data-reminder^="sms_"]')).toBeNull();
    expect(host.textContent).not.toContain("Keep my 24-hour text reminder off");
    const off = [...host.querySelectorAll("button")].find((item) => item.textContent?.includes("Keep my 2-hour text reminder off"));
    expect(off).toBeDefined();
    await act(async () => off!.click());
    expect(f.preference).toHaveBeenCalledExactlyOnceWith(session.clientId, "sms_2h", false);
    expect(f.write).not.toHaveBeenCalled();
  });

  it("refuses stale pilot proof if the confirmed name becomes unreadable, malformed or different", async () => {
    f.scope.mockResolvedValue({ confirmations: true, reminder_24h: false, reminder_2h: false });
    const valid = await proof();
    for (const changed of [null, "Example\nStudio", "Another Studio"]) {
      f.identity.mockReturnValue(changed && { sms_display_name: changed, sms_help_contact: "help@example.test" });
      expect((await renewAppointmentTexts(valid, true)).ok).toBe(false);
    }
    expect(f.write).not.toHaveBeenCalled();
  });
  it("keeps a one-way off action for explicit saved reminders after the offer closes", async () => {
    f.scope.mockResolvedValue("closed");
    f.preference.mockResolvedValueOnce({ ok: false, error: "Try again" }).mockResolvedValueOnce({ ok: true });
    const page = await PortalNotifications({ session });
    await act(async () => root.render(page));
    expect(host.querySelector('[data-testid="portal-sms-renewal"]')).toBeNull();
    expect(host.querySelector('[data-reminder^="sms_"]')).toBeNull();
    expect(host.textContent).not.toContain("Turn off my saved 24-hour");
    const off = () => [...host.querySelectorAll("button")].find((item) => item.textContent?.includes("Turn off my saved 2-hour"));
    await act(async () => off()!.click());
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("couldn’t confirm");
    await act(async () => off()!.click());
    expect(off()).toBeUndefined();
    expect(host.textContent).toContain("2-hour text reminder preference is off.");
    expect(f.preference.mock.calls).toEqual([[session.clientId, "sms_2h", false], [session.clientId, "sms_2h", false]]);
    expect(f.write).not.toHaveBeenCalled();
  });

  it("withdraws a pending renewal when client text availability closes", async () => {
    const first = await proof();
    f.scope.mockResolvedValue("closed");
    expect((await options())?.renewal).toBeNull();
    expect((await renewAppointmentTexts(first, true)).ok).toBe(false);
    expect(f.write).not.toHaveBeenCalled();
  });

  it("shows a masked number, keeps an unchecked choice inert and records the exact offer once without touching preferences", async () => {
    const view = await options();
    expect(view?.renewal?.lastFour).toBe("0112");
    expect(JSON.stringify(view)).not.toMatch(/session-on-file|scope-client|scope-studio|harness.local|416555|contact-revision/);
    const page = await PortalNotifications({ session });
    await act(async () => root.render(page));
    const section = host.querySelector('[data-testid="portal-sms-renewal"]')!;
    const box = section.querySelector("input")!;
    const submit = section.querySelector("button")!;
    expect(section.textContent).toContain(text.label);
    expect(section.textContent).toContain("ending in 0112");
    expect(section.innerHTML).not.toMatch(/session-on-file|harness.local|416555/);
    expect(box.checked).toBe(false);
    expect(submit.disabled).toBe(true);
    expect(f.write).not.toHaveBeenCalled();
    await act(async () => box.click());
    expect(f.write).not.toHaveBeenCalled();
    await act(async () => { submit.click(); submit.click(); });
    expect(f.write).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
      studioId: session.studioId, clientId: session.clientId, phone: "+14165550112", email: "Example@harness.local",
      source: "client_portal", sessionId: session.id, revision: "contact-revision",
      wordingVersion: "appointment_sms_consent_v4", wordingText: smsConsentWording(text),
    });
    expect(section.querySelector('[role="status"]')?.textContent).toContain("Agreement renewed.");
    expect(f.preference).not.toHaveBeenCalled();
    expect(f.filters).toHaveBeenCalledWith("clients", "studio_id", session.studioId);
    expect(f.filters).toHaveBeenCalledWith("clients", "id", session.clientId);
  });

  it("keeps booking finish reminder-only even for a client eligible for an agreement", async () => {
    f.rpc.mockResolvedValue({ data: "appointment_sms_consent_v4", error: null });
    f.preference.mockResolvedValue({ ok: true });
    const page = await PortalNotifications({ studioId: session.studioId, clientId: session.clientId });
    await act(async () => root.render(page));
    expect(f.select).toHaveBeenCalledWith("clients", "phone,sms_consent_at,sms_opted_out_at,sms_opt_out_source,archived_at");
    expect(f.filters).toHaveBeenCalledWith("clients", "studio_id", session.studioId);
    expect(f.filters).toHaveBeenCalledWith("clients", "id", session.clientId);
    expect(host.querySelector('[data-testid="portal-sms-renewal"]')).toBeNull();
    const reminder = host.querySelector<HTMLInputElement>('[data-reminder="sms_24h"] [role="switch"]')!;
    expect(reminder.checked).toBe(false);
    await act(async () => reminder.click());
    expect(f.preference).toHaveBeenCalledExactlyOnceWith(session.clientId, "sms_24h", true);
    expect(f.read).not.toHaveBeenCalled();
    expect(f.sender).not.toHaveBeenCalled();
    expect(f.write).not.toHaveBeenCalled();
  });

  it.each(["missing", "failed"])("keeps the portal reminder notice when the offer lookup is %s", async (outcome) => {
    if (outcome === "missing") f.read.mockResolvedValue(null);
    else f.read.mockRejectedValue(new Error("lookup unavailable"));
    const page = await PortalNotifications({ session });
    await act(async () => root.render(page));
    expect(f.read).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[data-testid="portal-sms-renewal"]')).toBeNull();
    expect(host.textContent).toContain("Text reminders are off.");
    expect(host.textContent).not.toContain("Reload after renewing");
    expect(f.write).not.toHaveBeenCalled();
    expect(f.preference).not.toHaveBeenCalled();
  });

  it("allows an eligible client without email, preserves the older wording and rejects replay", async () => {
    f.client.mockReturnValue({ ...client, email: null });
    f.sender.mockResolvedValue({ ...sender, source: "shared", account: { owner: "legacy" } });
    f.wording.mockResolvedValue({ offered: true, consent: { ...text, version: "appointment_sms_consent_v2", label: "Legacy notice" } });
    const first = await proof();
    expect(await renewAppointmentTexts(first, true)).toEqual({ ok: true });
    expect(f.write).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      email: null, wordingVersion: "appointment_sms_consent_v2", wordingText: expect.stringContaining("Legacy notice"),
    }));
    f.read.mockResolvedValue(null);
    expect((await renewAppointmentTexts(first, true)).ok).toBe(false);
    expect(f.write).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["no full session", () => f.session.mockResolvedValue({ ok: false, error: "Sign in again." })],
    ["another session", () => f.session.mockResolvedValue({ ok: true, session: { ...session, id: "new-session" } })],
    ["another client sharing the phone", () => f.session.mockResolvedValue({ ok: true, session: { ...session, clientId: "other" } })],
    ["another studio", () => f.session.mockResolvedValue({ ok: true, session: { ...session, studioId: "other" } })],
    ["changed number, same final digits", () => f.client.mockReturnValue({ ...client, phone: "+16045550112" })],
    ["changed email", () => f.client.mockReturnValue({ ...client, email: "new@harness.local" })],
    ["number changed away and back", () => f.read.mockResolvedValue({ revision: "new-revision" })],
    ["withdrawal", () => f.client.mockReturnValue({ ...client, sms_opted_out_at: "2026-12-29", sms_opt_out_source: "practitioner" })],
    ["standing STOP", () => f.read.mockResolvedValue(null)],
    ["changed disclosure", () => f.wording.mockResolvedValue({ offered: true, consent: { ...text, lines: ["New terms"] } })],
    ["wrong account wording", () => f.sender.mockResolvedValue({ ...sender, account: { owner: "legacy" } })],
    ["no sender", () => f.sender.mockResolvedValue({ ok: false })],
    ["offer closed", () => f.wording.mockResolvedValue({ offered: false, consent: text })],
  ] as const)("refuses %s after the page opened", async (_, change) => {
    const first = await proof();
    change();
    expect((await renewAppointmentTexts(first, true)).ok).toBe(false);
    expect(f.write).not.toHaveBeenCalled();
  });

  it("leaves reminder controls separate from an eligible renewal after a historical STOP", async () => {
    f.suppression.mockResolvedValue({ ok: true, suppressed: true });
    const view = await options();
    expect(view?.smsNotice).toContain("STOP");
    expect(view?.renewal?.lastFour).toBe("0112");
    f.read.mockResolvedValue(null);
    expect((await options())?.renewal).toBeNull();
    f.suppression.mockResolvedValue({ ok: false });
    f.read.mockResolvedValue({ revision: "contact-revision" });
    expect((await options())?.renewal).toBeNull();
    expect(f.write).not.toHaveBeenCalled();
  });

  it("keeps ordinary reminder saves and ineligible clients off the renewal path", async () => {
    await getReminderOptions(createAdminClient(), session.studioId, session.clientId);
    f.client.mockReturnValue({ ...client, sms_consent_at: null });
    expect((await options())?.renewal).toBeNull();
    f.client.mockReturnValue({ ...client, phone: null });
    expect((await options())?.renewal).toBeNull();
    expect(f.read).not.toHaveBeenCalled();
    expect(f.sender).not.toHaveBeenCalled();
  });

  it("refuses an unchecked choice or a modified proof and never reports an uncertain save as complete", async () => {
    const first = await proof();
    expect((await renewAppointmentTexts(first, false)).ok).toBe(false);
    expect((await renewAppointmentTexts("0".repeat(64), true)).ok).toBe(false);
    expect(f.write).not.toHaveBeenCalled();
    f.write.mockResolvedValueOnce(false).mockRejectedValueOnce(new Error(client.email));
    expect((await renewAppointmentTexts(first, true)).ok).toBe(false);
    const failed = await renewAppointmentTexts(first, true);
    expect(failed.ok).toBe(false);
    expect(JSON.stringify(failed)).not.toContain("harness.local");
    expect(f.after).not.toHaveBeenCalled();
  });
});
