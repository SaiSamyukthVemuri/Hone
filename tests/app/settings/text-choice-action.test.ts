import { beforeEach, describe, expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({ role: "owner", active: true, studio: "studio-1", answer: { data: "saved" as unknown, error: null as unknown }, calls: [] as unknown[] }));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: async () => ({
  practitioner: { id: "p", role: h.role, active: h.active, user_id: "owner", studio_id: h.studio }, studio: { id: "studio-1" },
}) }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({ rpc: async (fn: string, args: unknown) => (h.calls.push([fn, args]), h.answer) }) }));
import { saveTextChoiceAction } from "@/app/(app)/settings/integrations/text-messaging/actions";
const send = (fields: Record<string, string> = { textKindsShown: "yes", send_confirmation_sms: "yes" }) => {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  return saveTextChoiceAction({ ok: true, message: null }, form);
};
beforeEach(() => { Object.assign(h, { role: "owner", active: true, studio: "studio-1", answer: { data: "saved", error: null }, calls: [] }); });

describe("changing the chosen texts before the approval", () => {
  it("refuses a stale offer without claiming approval or saving under an inactive or mismatched owner", async () => {
    h.active = false;
    expect((await send()).ok).toBe(false);
    h.active = true;
    h.studio = "studio-2";
    expect((await send()).ok).toBe(false);
    expect(h.calls).toEqual([]);
    h.studio = "studio-1";
    h.answer = { data: "not_open", error: null };
    const result = await send();
    expect(result.ok).toBe(false);
    expect(result.message).toContain("Reload");
    expect(result.message).not.toContain("approved");
  });
  it("saves the owner's choice for the studio of the session", async () => {
    expect(await send()).toEqual({ ok: true, message: "Saved." });
    expect(h.calls).toEqual([["choose_studio_texts", { p_studio: "studio-1", p_confirmations: true, p_reminder_24h: false, p_reminder_2h: false }]]);
  });
  it.each(["practitioner", "receptionist"])("a %s changes nothing", async (role) => {
    h.role = role;
    expect(await send()).toEqual({ ok: false, message: "Only the studio owner can choose the texts." });
    expect(h.calls).toEqual([]);
  });
  it.each<[string, unknown, unknown]>([["a failed write", null, { code: "XX000" }], ["an approval that came first", "not_open", null]])("%s is not shown as saved", async (_name, data, error) => {
    h.answer = { data, error };
    expect((await send()).ok).toBe(false);
  });
});
