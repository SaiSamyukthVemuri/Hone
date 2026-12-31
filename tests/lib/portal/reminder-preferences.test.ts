import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { loadReminderChoices, loadReminderChoiceState } from "@/lib/portal/reminder-preferences";

const DEFAULTS = { email_24h: true, email_2h: true, sms_24h: true, sms_2h: true, email_rebooking: true };

function admin(result: { data: unknown; error: unknown }) {
  const query = {
    select: () => query,
    eq: () => query,
    then: (resolve: (value: unknown) => unknown) => Promise.resolve(result).then(resolve),
  };
  return { from: () => query } as unknown as SupabaseClient;
}

const missingTable = {
  code: "PGRST205",
  message: "Could not find the table 'public.client_reminder_preferences' in the schema cache",
};

describe("reminder choices before 0466 is applied", () => {
  it("keeps every reminder flowing when the table does not exist yet", async () => {
    expect(await loadReminderChoices(admin({ data: null, error: missingTable }), "s", "c")).toEqual(DEFAULTS);
    expect(await loadReminderChoices(admin({
      data: null,
      error: { code: "42P01", message: 'relation "public.client_reminder_preferences" does not exist' },
    }), "s", "c")).toEqual(DEFAULTS);
  });

  it("tells the portal panel the choices are not installed", async () => {
    expect(await loadReminderChoiceState(admin({ data: null, error: missingTable }), "s", "c"))
      .toEqual({ kind: "not_installed" });
  });

  it("still fails closed on any other read failure", async () => {
    expect(await loadReminderChoices(admin({ data: null, error: { code: "57014", message: "timeout" } }), "s", "c"))
      .toBeNull();
    expect(await loadReminderChoices(admin({
      data: null,
      error: { code: "PGRST205", message: "Could not find the table 'public.other_table' in the schema cache" },
    }), "s", "c")).toBeNull();
  });

  it("distinguishes an explicit SMS preference from defaults without altering delivery choices", async () => {
    expect(await loadReminderChoiceState(admin({ data: [], error: null }), "s", "c"))
      .toEqual({ kind: "ok", choices: DEFAULTS, savedSms: [] });
    const data = [
      { reminder: "sms_2h", enabled: true }, { reminder: "sms_24h", enabled: false }, { reminder: "email_24h", enabled: true },
    ];
    expect(await loadReminderChoiceState(admin({ data, error: null }), "s", "c"))
      .toEqual({ kind: "ok", choices: { ...DEFAULTS, sms_24h: false }, savedSms: ["sms_2h"] });
  });

  it("applies saved opt-outs", async () => {
    expect(await loadReminderChoices(admin({ data: [{ reminder: "sms_2h", enabled: false }], error: null }), "s", "c"))
      .toEqual({ ...DEFAULTS, sms_2h: false });
  });
});
