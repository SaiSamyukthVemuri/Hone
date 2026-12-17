// HON-311: the owner's two waitlist email switches. Owner only, two keys only, and a missing column (0522 not applied)
// is a calm refusal, not an error page.
import { beforeEach, describe, expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({ role: "owner", updates: [] as Array<Record<string, unknown>>, error: null as null | { code: string; message: string } }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: async () => ({ practitioner: { role: h.role }, studio: { id: "s1" } }) }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: () => ({ update: (row: Record<string, unknown>) => ({ eq: async () => { h.updates.push(row); return { error: h.error }; } }) }),
  }),
}));
import { setWaitlistClientEmailAction } from "@/app/(app)/settings/waitlist/client-emails-actions";

const form = (key: string, value: string) => { const f = new FormData(); f.set("key", key); f.set("value", value); return f; };
beforeEach(() => { h.role = "owner"; h.updates = []; h.error = null; });

describe("waitlist client email switches", () => {
  it("an owner turns either switch on or off", async () => {
    expect(await setWaitlistClientEmailAction(form("send_waitlist_invitation_reminder_email", "true"))).toEqual({ ok: true });
    expect(await setWaitlistClientEmailAction(form("send_waitlist_withdrawn_email", "false"))).toEqual({ ok: true });
    expect(h.updates).toEqual([{ send_waitlist_invitation_reminder_email: true }, { send_waitlist_withdrawn_email: false }]);
  });

  it("a non-owner, another column or a bad value changes nothing", async () => {
    h.role = "staff";
    expect((await setWaitlistClientEmailAction(form("send_waitlist_withdrawn_email", "true"))).ok).toBe(false);
    h.role = "owner";
    expect((await setWaitlistClientEmailAction(form("send_card_declined_email", "true"))).ok).toBe(false);
    expect((await setWaitlistClientEmailAction(form("send_waitlist_withdrawn_email", "yes"))).ok).toBe(false);
    expect(h.updates).toEqual([]);
  });

  it("before 0522 is applied the save is refused calmly", async () => {
    h.error = { code: "PGRST204", message: "Could not find the 'send_waitlist_withdrawn_email' column of 'studios'" };
    expect(await setWaitlistClientEmailAction(form("send_waitlist_withdrawn_email", "true"))).toEqual({ ok: false, error: "This setting isn't available yet." });
  });
});
