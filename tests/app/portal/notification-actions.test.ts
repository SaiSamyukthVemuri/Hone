import { beforeEach, describe, expect, it, vi } from "vitest";
import { saveReminderChoice } from "@/app/portal/notification-actions";
import { loadReminderChoices } from "@/lib/portal/reminder-preferences";
import type { SupabaseClient } from "@supabase/supabase-js";

const fake = vi.hoisted(() => ({
  scope: vi.fn(),
  session: vi.fn(),
  rpc: vi.fn(),
  suppression: vi.fn(),
  upsert: vi.fn(),
  studio: { send_24h_reminders: true, send_2h_reminders: true, send_24h_sms_reminders: true, send_2h_sms_reminders: false },
  client: { phone: "+14165550101", sms_consent_at: "2026-12-02", sms_opted_out_at: null as string | null, archived_at: null },
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/sms/client-sms-scope", () => ({ readClientSmsScope: fake.scope }));
vi.mock("@/lib/portal/session", () => ({ requirePortalSessionForAction: fake.session }));
vi.mock("@/lib/sms/phone-suppression-lookup", () => ({ lookupPhoneWideSuppression: fake.suppression }));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    rpc: fake.rpc,
    from(table: string) {
      const builder = {
        eq: () => builder,
        is: () => builder,
        select: () => builder,
        maybeSingle: async () => ({ data: table === "studios" ? fake.studio : fake.client, error: null }),
        upsert: (record: { enabled: boolean }) => {
          fake.upsert(table, record);
          return { select: () => ({ single: async () => ({ data: { enabled: record.enabled }, error: null }) }) };
        },
      };
      return builder;
    },
  }),
}));

describe("portal reminder preferences", () => {
  beforeEach(() => {
    fake.scope.mockReset().mockResolvedValue("ordinary");
    fake.session.mockResolvedValue({ ok: true, session: { studioId: "s", clientId: "c" } });
    fake.suppression.mockResolvedValue({ ok: true, suppressed: false });
    fake.client.sms_opted_out_at = null;
    fake.rpc.mockReset().mockResolvedValue({ data: "appointment_sms_consent_v4", error: null });
    fake.upsert.mockClear();
  });

  it("writes only the authenticated client's selected reminder", async () => {
    expect(await saveReminderChoice("c", "sms_24h", true)).toEqual({ ok: true });
    expect(fake.rpc).toHaveBeenCalledExactlyOnceWith("sms_client_consent_version", {
      p_studio_id: "s", p_client_id: "c", p_phone: "+14165550101", p_purpose: "appointment_reminders",
    });
    expect(fake.upsert).toHaveBeenCalledWith("client_reminder_preferences", {
      studio_id: "s", client_id: "c", reminder: "sms_24h", enabled: true, updated_at: expect.any(String),
    });
    expect(fake.upsert).toHaveBeenCalledTimes(1);
  });

  it("rechecks covered reminders while keeping email and opt-outs independent", async () => {
    const grant = { confirmations: true, reminder_24h: false, reminder_2h: true };
    fake.scope.mockResolvedValue(grant);
    expect((await saveReminderChoice("c", "sms_24h", true)).ok).toBe(false);
    expect((await saveReminderChoice("c", "sms_2h", true)).ok).toBe(false);
    fake.scope.mockResolvedValueOnce("closed").mockRejectedValueOnce(new Error("scope unavailable"));
    expect((await saveReminderChoice("c", "sms_24h", true)).ok).toBe(false);
    expect((await saveReminderChoice("c", "sms_24h", true)).ok).toBe(false);
    expect(fake.upsert).not.toHaveBeenCalled();
    expect(fake.scope).toHaveBeenLastCalledWith(expect.anything(), "s");
    fake.scope.mockResolvedValue({ ...grant, reminder_24h: true });
    fake.rpc.mockResolvedValue({ data: "appointment_sms_pilot_v1_2", error: null });
    expect((await saveReminderChoice("c", "sms_24h", true)).ok).toBe(true);
    fake.scope.mockResolvedValue("closed");
    expect((await saveReminderChoice("c", "sms_24h", true)).ok).toBe(false);
    expect((await saveReminderChoice("c", "email_24h", true)).ok).toBe(true);
    expect((await saveReminderChoice("c", "sms_24h", false)).ok).toBe(true);
    expect(fake.upsert.mock.calls.map(([, r]) => [r.reminder, r.enabled])).toEqual([
      ["sms_24h", true], ["email_24h", true], ["sms_24h", false],
    ]);
  });

  it.each([[1, false, false], [2, true, false], [3, true, false], [4, false, true], [5, false, true], [6, true, true], [7, true, true]] as const)(
    "reopening both owner switches cannot broaden a personal agreement with mask %i", async (mask, day, soon) => {
      fake.scope.mockResolvedValue({ confirmations: true, reminder_24h: true, reminder_2h: true });
      fake.studio.send_2h_sms_reminders = true;
      try {
        fake.rpc.mockResolvedValue({ data: `appointment_sms_pilot_v1_${mask}`, error: null });
        expect((await saveReminderChoice("c", "sms_24h", true)).ok).toBe(day);
        expect((await saveReminderChoice("c", "sms_2h", true)).ok).toBe(soon);
        expect(fake.upsert).toHaveBeenCalledTimes(Number(day) + Number(soon));
        fake.suppression.mockResolvedValue({ ok: true, suppressed: true });
        expect((await saveReminderChoice("c", "sms_24h", true)).ok).toBe(false);
        expect((await saveReminderChoice("c", "sms_2h", true)).ok).toBe(false);
        expect((await saveReminderChoice("c", "email_24h", true)).ok).toBe(true);
        expect((await saveReminderChoice("c", "sms_2h", false)).ok).toBe(true);
        expect(fake.upsert).toHaveBeenCalledTimes(Number(day) + Number(soon) + 2);
      } finally {
        fake.studio.send_2h_sms_reminders = false;
      }
    },
  );

  it.each([
    { reason: "a stamp without a matching agreement", data: "", error: null },
    { reason: "a failed consent lookup", data: null, error: { code: "57014" } },
    { reason: "an old agreement with no phone proof", data: "legacy_client_row_v1", error: null },
  ])("keeps SMS off after $reason but still permits email and disabling SMS", async ({ data, error }) => {
    fake.rpc.mockResolvedValue({ data, error });
    expect((await saveReminderChoice("c", "sms_24h", true)).ok).toBe(false);
    expect(fake.upsert).not.toHaveBeenCalled();
    expect((await saveReminderChoice("c", "email_24h", true)).ok).toBe(true);
    expect((await saveReminderChoice("c", "sms_24h", false)).ok).toBe(true);
    expect(fake.upsert).toHaveBeenCalledTimes(2);
  });

  it("rejects a changed session, disabled studio choice and unknown field", async () => {
    expect((await saveReminderChoice("other", "email_24h", true)).ok).toBe(false);
    expect((await saveReminderChoice("c", "sms_2h", true)).ok).toBe(false);
    expect((await saveReminderChoice("c", "sms_consent_at" as never, true)).ok).toBe(false);
    fake.session.mockResolvedValue({ ok: false, error: "Expired" });
    expect((await saveReminderChoice("c", "email_2h", false)).ok).toBe(false);
    expect(fake.upsert).not.toHaveBeenCalled();
  });

  it("never reactivates SMS after STOP or when suppression cannot be checked", async () => {
    fake.suppression.mockResolvedValueOnce({ ok: true, suppressed: true }).mockResolvedValueOnce({ ok: false });
    expect((await saveReminderChoice("c", "sms_24h", true)).ok).toBe(false);
    expect((await saveReminderChoice("c", "sms_24h", true)).ok).toBe(false);
    fake.client.sms_opted_out_at = "2026-12-03";
    expect((await saveReminderChoice("c", "sms_24h", true)).ok).toBe(false);
    expect(fake.upsert).not.toHaveBeenCalled();
    expect((await saveReminderChoice("c", "sms_24h", false)).ok).toBe(true);
  });

  it("loads independent settings for the current studio and client or fails closed", async () => {
    const eq = vi.fn();
    const builder = { select: () => builder, eq };
    const admin = { from: () => builder } as unknown as SupabaseClient;
    eq.mockReturnValueOnce(builder).mockResolvedValueOnce({ data: [{ reminder: "sms_2h", enabled: false }], error: null });
    expect(await loadReminderChoices(admin, "s", "c")).toEqual({ email_24h: true, email_2h: true, sms_24h: true, sms_2h: false, email_rebooking: true });
    expect(eq).toHaveBeenCalledWith("studio_id", "s");
    expect(eq).toHaveBeenCalledWith("client_id", "c");
    eq.mockReturnValueOnce(builder).mockResolvedValueOnce({ data: [{ reminder: "sms_2h", enabled: "true" }], error: null });
    expect(await loadReminderChoices(admin, "s", "c")).toBeNull();
  });
});
