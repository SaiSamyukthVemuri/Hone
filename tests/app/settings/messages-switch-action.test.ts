import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const st = vi.hoisted(() => ({
  role: "owner" as string,
  studio: {} as Record<string, unknown>,
  updates: [] as Array<{ patch: Record<string, unknown>; id: unknown }>,
  error: null as { code?: string; message: string } | null,
  revalidated: [] as string[],
}));
vi.mock("next/cache", () => ({ revalidatePath: (p: string) => st.revalidated.push(p) }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({ practitioner: { role: st.role }, studio: st.studio }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => {
      expect(table).toBe("studios");
      return {
        update: (patch: Record<string, unknown>) => ({
          eq: async (_col: string, id: unknown) => {
            st.updates.push({ patch, id });
            return { error: st.error };
          },
        }),
      };
    },
  }),
}));

import { setMessageChannelModeAction, setMessageEmailSwitchAction } from "@/app/(app)/settings/messages/actions";
import { CHANNEL_MODES, MODE_COLUMNS, MODE_NOTIFICATIONS, columnsForMode } from "@/lib/messages/channel-mode";
import { TEXTS_BEING_PREPARED } from "@/lib/sms/new-studio-texts";
import { EMAIL_SWITCH_KEYS } from "@/lib/messages/overview";

function form(key: string | null, value: string | null): FormData {
  const f = new FormData();
  if (key !== null) f.set("key", key);
  if (value !== null) f.set("value", value);
  return f;
}

beforeEach(() => {
  st.role = "owner";
  st.studio = { id: "studio-A", created_at: "2026-05-01T00:00:00Z" };
  st.updates.length = 0;
  st.error = null;
  st.revalidated.length = 0;
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("setMessageEmailSwitchAction", () => {
  it.each(EMAIL_SWITCH_KEYS)("writes exactly the one column %s, for the caller's own studio", async (key) => {
    expect(await setMessageEmailSwitchAction(form(key, "true"))).toEqual({ ok: true });
    expect(st.updates).toEqual([{ patch: { [key]: true }, id: "studio-A" }]);
    expect(st.revalidated).toContain("/settings/messages");
  });

  it("never touches the other email columns the older form writes", async () => {
    await setMessageEmailSwitchAction(form("send_24h_reminders", "true"));
    const patch = st.updates[0]!.patch;
    for (const other of ["notify_practitioner_on_new_booking", "show_treatment_time_to_clients", "auto_mark_no_shows", "send_no_show_followup"]) {
      expect(patch).not.toHaveProperty(other);
    }
  });

  it.each([
    ["send_no_show_followup", "true"],
    ["send_24h_sms_reminders", "true"],
    ["notify_practitioner_on_new_booking", "false"],
    ["send_24h_reminders", "yes"],
    [null, "true"],
    ["send_24h_reminders", null],
  ])("refuses key %s with value %s and writes nothing", async (key, value) => {
    const res = await setMessageEmailSwitchAction(form(key, value));
    expect(res.ok).toBe(false);
    expect(st.updates).toHaveLength(0);
  });

  it.each(["practitioner", "receptionist"])("refuses a %s and writes nothing", async (role) => {
    st.role = role;
    const res = await setMessageEmailSwitchAction(form("send_2h_reminders", "false"));
    expect(res).toEqual({ ok: false, error: "Only studio owners can change which messages are sent." });
    expect(st.updates).toHaveLength(0);
  });

  it("reports a failed write in plain words", async () => {
    st.error = { code: "42501", message: "denied" };
    const res = await setMessageEmailSwitchAction(form("send_2h_reminders", "false"));
    expect(res).toEqual({ ok: false, error: "Could not save this change. Please try again." });
    expect(st.revalidated).toHaveLength(0);
  });
});

describe("email switch turning a channel off", () => {
  it.each([
    ["send_confirmation_emails", "confirmation_email_fallback"],
    ["send_24h_reminders", "reminder_24h_email_fallback"],
    ["send_2h_reminders", "reminder_2h_email_fallback"],
  ])("clears the fallback in the same update when %s goes off", async (key, fallback) => {
    await setMessageEmailSwitchAction(form(key, "false"));
    expect(st.updates).toEqual([{ patch: { [key]: false, [fallback]: false }, id: "studio-A" }]);
  });
  it("writes only the intake column for the intake reminder", async () => {
    await setMessageEmailSwitchAction(form("send_intake_reminders", "false"));
    expect(st.updates[0]!.patch).toEqual({ send_intake_reminders: false });
  });
});

function modeForm(notification: string | null, mode: string | null): FormData {
  const f = new FormData();
  if (notification !== null) f.set("notification", notification);
  if (mode !== null) f.set("mode", mode);
  return f;
}

describe("setMessageChannelModeAction", () => {
  it.each(MODE_NOTIFICATIONS.flatMap((n) => CHANNEL_MODES.map((m) => [n, m] as const)))("writes email, text and fallback together for %s = %s", async (n, m) => {
    expect(await setMessageChannelModeAction(modeForm(n, m))).toEqual({ ok: true });
    expect(st.updates).toEqual([{ patch: columnsForMode(n, m), id: "studio-A" }]);
    expect(Object.keys(st.updates[0]!.patch)).toHaveLength(3);
  });
  it.each(MODE_NOTIFICATIONS)("a studio that waits for the texting release cannot turn on texts for %s here either", async (n) => {
    st.studio = { id: "studio-A", created_at: "2026-12-23T00:00:00Z", [MODE_COLUMNS[n].sms]: false };
    for (const mode of ["sms", "both", "sms_email_fallback"]) {
      expect(await setMessageChannelModeAction(modeForm(n, mode))).toEqual({ ok: false, error: TEXTS_BEING_PREPARED });
    }
    expect(st.updates).toEqual([]);
    for (const mode of ["email", "off"]) expect(await setMessageChannelModeAction(modeForm(n, mode))).toEqual({ ok: true });
    expect(st.updates).toHaveLength(2);
  });
  it("a text that is already on keeps its choices for a studio that waits", async () => {
    st.studio = { id: "studio-A", created_at: "2026-12-23T00:00:00Z", send_24h_sms_reminders: true };
    expect(await setMessageChannelModeAction(modeForm("reminder_24h", "sms_email_fallback"))).toEqual({ ok: true });
    expect(await setMessageChannelModeAction(modeForm("reminder_2h", "sms"))).toEqual({ ok: false, error: TEXTS_BEING_PREPARED });
    expect(st.updates).toHaveLength(1);
  });
  it("refuses unknown notifications and modes without writing", async () => {
    for (const [n, m] of [["intake", "email"], ["confirmation", "fax"], [null, "email"], ["reminder_2h", null]] as const) {
      expect(await setMessageChannelModeAction(modeForm(n, m))).toEqual({ ok: false, error: "Could not save this change. Please try again." });
    }
    expect(st.updates).toEqual([]);
  });
  it.each(["practitioner", "receptionist"])("refuses a %s", async (role) => {
    st.role = role;
    expect((await setMessageChannelModeAction(modeForm("confirmation", "both"))).ok).toBe(false);
    expect(st.updates).toEqual([]);
  });
  it("reports a failed save without detail", async () => {
    st.error = { code: "23514", message: "violates check constraint" };
    expect(await setMessageChannelModeAction(modeForm("reminder_24h", "sms_email_fallback"))).toEqual({ ok: false, error: "Could not save this change. Please try again." });
  });
});
