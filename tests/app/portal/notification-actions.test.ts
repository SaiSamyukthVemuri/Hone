import { beforeEach, describe, expect, it, vi } from "vitest";
import { replayPair } from "../../helpers/replay";
import { saveReminderChoice } from "@/app/portal/notification-actions";
import { loadReminderChoices } from "@/lib/portal/reminder-preferences";
import type { SupabaseClient } from "@supabase/supabase-js";

const fake = vi.hoisted(() => ({
  session: vi.fn(),
  suppression: vi.fn(),
  upsert: vi.fn(),
  studio: { send_24h_reminders: true, send_2h_reminders: true, send_24h_sms_reminders: true, send_2h_sms_reminders: false },
  client: { phone: "+14165550101", sms_consent_at: "2026-12-02", sms_opted_out_at: null as string | null, archived_at: null },
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/portal/session", () => ({ requirePortalSessionForAction: fake.session }));
vi.mock("@/lib/sms/phone-suppression-lookup", () => ({ lookupPhoneWideSuppression: fake.suppression }));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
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
    fake.session.mockResolvedValue({ ok: true, session: { studioId: "s", clientId: "c" } });
    fake.suppression.mockResolvedValue({ ok: true, suppressed: false });
    fake.client.sms_opted_out_at = null;
    fake.upsert.mockClear();
  });

  it("[seed 6204] paired preferences converge and a delayed retry after STOP cannot restore SMS", async () => {
    const enable = () => saveReminderChoice("c", "sms_24h", true);
    expect(await replayPair(enable)).toEqual([{ ok: true }, { ok: true }]);
    expect(fake.upsert).toHaveBeenCalledTimes(2);
    expect(fake.upsert.mock.calls[0]).toEqual(fake.upsert.mock.calls[1]);
    fake.client.sms_opted_out_at = "2026-12-03";
    expect((await enable()).ok).toBe(false);
    expect(fake.upsert).toHaveBeenCalledTimes(2);
  });

  it("writes only the authenticated client's selected reminder", async () => {
    expect(await saveReminderChoice("c", "sms_24h", true)).toEqual({ ok: true });
    expect(fake.upsert).toHaveBeenCalledWith("client_reminder_preferences", {
      studio_id: "s", client_id: "c", reminder: "sms_24h", enabled: true, updated_at: expect.any(String),
    });
    expect(fake.upsert).toHaveBeenCalledTimes(1);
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
