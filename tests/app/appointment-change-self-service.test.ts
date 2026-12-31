// @vitest-environment jsdom
import { randomUUID } from "node:crypto";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PortalNotifications } from "@/app/portal/PortalNotifications";
import { setAppointmentChangeConsent } from "@/app/portal/appointment-change-actions";
import { AppointmentChangeSettings } from "@/app/(app)/settings/integrations/text-messaging/AppointmentChangeSettings";
import { saveAppointmentChangeSwitch } from "@/app/(app)/settings/integrations/text-messaging/appointment-change-actions";
import { appointmentChangeConsentWording } from "@/lib/sms/appointment-change";

const f = vi.hoisted(() => ({
  actor: vi.fn(), session: vi.fn(), allowed: vi.fn(), ownerRpc: vi.fn(), serviceRpc: vi.fn(), route: vi.fn(),
  current: vi.fn(), filter: vi.fn(), clear: vi.fn(), reminder: vi.fn(), refresh: vi.fn(), loadChoices: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: f.refresh }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: f.actor, requirePractitionerWithStudio: f.actor }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: f.ownerRpc }) }));
vi.mock("@/app/(app)/settings/integrations/text-messaging/text-setting-permission", () => ({ canEnableTextSetting: f.allowed }));
vi.mock("@/lib/portal/session", () => ({ requirePortalSessionForAction: f.session }));
vi.mock("@/lib/portal/reminder-preferences", () => ({ loadReminderChoiceState: f.loadChoices }));
vi.mock("@/lib/portal/reminder-options", () => ({ getReminderOptions: async () => ({ offered: {}, smsNotice: "", renewal: null }) }));
vi.mock("@/app/portal/notification-actions", () => ({ saveReminderChoice: f.reminder }));
vi.mock("@/app/portal/sms-renewal-actions", () => ({ renewAppointmentTexts: f.reminder }));
vi.mock("@/lib/sms/appointment-change-route", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/sms/appointment-change-route")>(),
  changeRoute: f.route, changePhoneClear: f.clear,
  changePhoneArgs: (phone: string) => ({ p_phone: phone, p_phone_hashes: [], p_key_ids: [] }),
}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    rpc: f.serviceRpc,
    from(table: string) {
      const q = {
        select: (column: string) => { f.filter(table, column); return q; },
        eq: (key: string, value: string) => { f.filter(key, value); return q; },
        is: (key: string, value: unknown) => { f.filter(key, value); return q; },
        maybeSingle: f.current,
      };
      return q;
    },
  }),
}));

const studioId = randomUUID();
const actor = { active: true, role: "owner", user_id: randomUUID(), studio_id: studioId };
const session = { id: randomUUID(), studioId, clientId: randomUUID(), expiresAt: "2031-07-14" };
const phone = "+14165550158";
const offer = {
  version: "appointment_changes_v1", wording: appointmentChangeConsentWording("Fictional studio"),
  enabled: false, revision: "a".repeat(64),
};
const accept = { ...offer, action: "agree", accepted: true } as const;
const withdrawal = "b".repeat(64);
const reply = (data: unknown) => ({ data, error: null });
let root: Root;
let host: HTMLElement;
const button = (parent: Element) => parent.querySelector<HTMLButtonElement>("button")!;
const settings = () => Array.from(host.querySelectorAll<HTMLInputElement>('[role="switch"]'));
const writes = () => f.serviceRpc.mock.calls.filter(([, args]) => ["agree", "withdraw"].includes(args.p_action));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
beforeEach(() => {
  vi.resetAllMocks();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  f.actor.mockResolvedValue({ studio: { id: studioId }, practitioner: actor });
  f.session.mockResolvedValue({ ok: true, session });
  f.allowed.mockResolvedValue(true);
  f.ownerRpc.mockResolvedValue(reply({ cancellations: false, reschedules: false }));
  f.loadChoices.mockResolvedValue({ kind: "ok", choices: {} });
  f.current.mockResolvedValue(reply({ phone }));
  f.route.mockResolvedValue({ tag: "c".repeat(64), name: "Fictional studio" });
  f.clear.mockResolvedValue(true);
  f.serviceRpc.mockImplementation(async (name, args) => {
    if (name !== "appointment_change_sms_consent") throw new Error("Unexpected RPC");
    if (args.p_action === "status") return reply({ accepting: true, withdrawal: null });
    if (args.p_action === "offer") return reply(offer);
    if (args.p_action === "agree" || args.p_action === "withdraw") return reply(true);
    throw new Error("Unexpected action");
  });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("personal choice on the signed-in portal", () => {
  it("uses only the current contact and submits exactly one unchecked-by-default agreement", async () => {
    const page = await PortalNotifications({ session });
    await act(async () => root.render(page));
    const section = host.querySelector('[data-testid="portal-appointment-changes"]')!;
    const box = section.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(box.checked).toBe(false);
    expect(button(section).disabled).toBe(true);
    expect(section.textContent).toContain(offer.wording);
    expect(section.textContent).toContain("0158");
    for (const secret of [session.id, session.clientId, phone]) expect(section.outerHTML).not.toContain(secret);
    expect(writes()).toHaveLength(0);
    expect(f.filter).toHaveBeenCalledWith("clients", "phone");
    expect(f.filter).toHaveBeenCalledWith("studio_id", studioId);
    expect(f.filter).toHaveBeenCalledWith("id", session.clientId);
    expect(f.filter).toHaveBeenCalledWith("archived_at", null);
    await act(async () => box.click());
    await act(async () => { button(section).click(); button(section).click(); });
    expect(writes()).toEqual([["appointment_change_sms_consent", expect.objectContaining({
      p_action: "agree", p_studio_id: studioId, p_client_id: session.clientId, p_session_id: session.id,
      p_phone: phone, p_revision: offer.revision, p_wording: offer.wording, p_version: offer.version,
    })]]);
    expect(f.reminder).not.toHaveBeenCalled();
    expect(section.textContent).toContain("doesn’t undo a STOP");
  });

  it("never offers changes in a reminder-only render and refuses stale, modified or unchecked decisions", async () => {
    const page = await PortalNotifications({ studioId, clientId: session.clientId });
    await act(async () => root.render(page));
    expect(host.querySelector('[data-testid="portal-appointment-changes"]')).toBeNull();
    expect(f.serviceRpc).not.toHaveBeenCalled();
    f.session.mockResolvedValueOnce({ ok: false, error: "Sign in again." });
    expect((await setAppointmentChangeConsent(accept)).ok).toBe(false);
    for (const patch of [{ accepted: false }, { revision: withdrawal }, { wording: "Other" }, { version: "appointment_sms_consent_v4" }]) {
      expect((await setAppointmentChangeConsent({ ...accept, ...patch })).ok).toBe(false);
    }
    f.clear.mockResolvedValueOnce(false);
    expect((await setAppointmentChangeConsent(accept)).ok).toBe(false);
    expect(writes()).toEqual([]);
    expect(f.refresh).not.toHaveBeenCalled();
  });

  it("preserves withdrawal through unrelated read and sender failures, without a personal contact read", async () => {
    f.serviceRpc.mockResolvedValueOnce(reply({ accepting: false, withdrawal }));
    f.loadChoices.mockRejectedValue(new Error("offline"));
    f.route.mockRejectedValue(new Error("inactive"));
    const page = await PortalNotifications({ session });
    await act(async () => root.render(page));
    const section = host.querySelector('[data-testid="portal-appointment-changes"]')!;
    expect(section.querySelector("input")).toBeNull();
    expect(button(section).textContent).toMatch(/Turn off/);
    await act(async () => button(section).click());
    expect(writes()).toEqual([["appointment_change_sms_consent", {
      p_action: "withdraw", p_studio_id: studioId, p_client_id: session.clientId,
      p_session_id: session.id, p_revision: withdrawal,
    }]]);
    expect(f.current).not.toHaveBeenCalled();
    expect(f.route).not.toHaveBeenCalled();
    expect(f.reminder).not.toHaveBeenCalled();
    expect(section.textContent).toContain("turned off");
  });

  it("does not claim a save when consent persistence is uncertain", async () => {
    f.serviceRpc.mockResolvedValueOnce(reply(offer)).mockRejectedValueOnce(new Error("offline"));
    expect(await setAppointmentChangeConsent(accept)).toMatchObject({ ok: false });
    expect(writes()).toHaveLength(1);
    expect(f.refresh).not.toHaveBeenCalled();
  });
});

describe("owner-only appointment change settings", () => {
  it("saves only the selected switch and never changes the other one or any client", async () => {
    f.ownerRpc.mockResolvedValueOnce(reply({ cancellations: false, reschedules: false }))
      .mockResolvedValueOnce(reply({ cancellations: false, reschedules: true }));
    const view = await AppointmentChangeSettings({ studioId });
    await act(async () => root.render(view));
    expect(settings().map((s) => s.checked)).toEqual([false, false]);
    await act(async () => settings()[1].click());
    expect(settings().map((s) => s.checked)).toEqual([false, true]);
    expect(f.ownerRpc).toHaveBeenLastCalledWith("owner_appointment_change_sms", {
      p_studio_id: studioId, p_cancellations: null, p_reschedules: true,
    });
    expect(f.serviceRpc).not.toHaveBeenCalled();
    expect(f.allowed).toHaveBeenCalledTimes(2);
  });

  it("blocks enabling on eligibility loss but always lets the owner turn an active setting off", async () => {
    f.allowed.mockResolvedValue(false);
    f.ownerRpc.mockResolvedValueOnce(reply({ cancellations: true, reschedules: false }))
      .mockResolvedValueOnce(reply({ cancellations: false, reschedules: false }));
    const view = await AppointmentChangeSettings({ studioId });
    await act(async () => root.render(view));
    expect(settings().map((s) => s.disabled)).toEqual([false, true]);
    expect((await saveAppointmentChangeSwitch(studioId, "reschedules", true)).ok).toBe(false);
    await act(async () => settings()[0].click());
    expect(settings().map((s) => s.checked)).toEqual([false, false]);
    expect(f.ownerRpc).toHaveBeenCalledTimes(2);
    expect(f.ownerRpc).toHaveBeenLastCalledWith("owner_appointment_change_sms", {
      p_studio_id: studioId, p_cancellations: false, p_reschedules: null,
    });
  });

  it("refuses inactive, nonowner, wrong-studio and malformed actions before writing", async () => {
    for (const patch of [{ active: false }, { role: "practitioner" }, { studio_id: randomUUID() }, { user_id: "" }]) {
      f.actor.mockResolvedValueOnce({ studio: { id: studioId }, practitioner: { ...actor, ...patch } });
      expect((await saveAppointmentChangeSwitch(studioId, "reschedules", false)).ok).toBe(false);
    }
    expect((await saveAppointmentChangeSwitch(randomUUID(), "cancellations", true)).ok).toBe(false);
    expect((await saveAppointmentChangeSwitch(studioId, "reminders" as never, true)).ok).toBe(false);
    expect((await saveAppointmentChangeSwitch(studioId, "reschedules", "yes" as never)).ok).toBe(false);
    expect(f.ownerRpc).not.toHaveBeenCalled();
    expect(f.allowed).not.toHaveBeenCalled();
  });
});
