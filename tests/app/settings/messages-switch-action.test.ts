import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const st = vi.hoisted(() => ({
  role: "owner" as string,
  updates: [] as Array<{ patch: Record<string, unknown>; id: unknown }>,
  error: null as { code?: string; message: string } | null,
  revalidated: [] as string[],
}));
vi.mock("next/cache", () => ({ revalidatePath: (p: string) => st.revalidated.push(p) }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({ practitioner: { role: st.role }, studio: { id: "studio-A" } }),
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

import { setMessageEmailSwitchAction } from "@/app/(app)/settings/messages/actions";
import { EMAIL_SWITCH_KEYS } from "@/lib/messages/overview";

function form(key: string | null, value: string | null): FormData {
  const f = new FormData();
  if (key !== null) f.set("key", key);
  if (value !== null) f.set("value", value);
  return f;
}

beforeEach(() => {
  st.role = "owner";
  st.updates.length = 0;
  st.error = null;
  st.revalidated.length = 0;
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("setMessageEmailSwitchAction", () => {
  it.each(EMAIL_SWITCH_KEYS)("writes exactly the one column %s, for the caller's own studio", async (key) => {
    expect(await setMessageEmailSwitchAction(form(key, "false"))).toEqual({ ok: true });
    expect(st.updates).toEqual([{ patch: { [key]: false }, id: "studio-A" }]);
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
