import { beforeEach, describe, expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({ role: "owner", error: null as unknown, calls: [] as unknown[] }));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: async () => ({ practitioner: { id: "p", role: h.role }, studio: { id: "studio-1" } }) }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({ rpc: async (fn: string, args: unknown) => (h.calls.push([fn, args]), { data: null, error: h.error }) }) }));
import { stopTextingRemindersAction } from "@/app/(app)/settings/integrations/text-messaging/actions";
beforeEach(() => { Object.assign(h, { role: "owner", error: null, calls: [] }); });

describe("stopping the reminders to set up texts", () => {
  it("the owner stops them for the studio of the session", async () => {
    await stopTextingRemindersAction();
    expect(h.calls).toEqual([["stop_studio_texting_reminders", { p_studio: "studio-1" }]]);
  });
  it.each(["practitioner", "receptionist"])("a %s stops nothing", async (role) => {
    h.role = role;
    await stopTextingRemindersAction();
    expect(h.calls).toEqual([]);
  });
  it("a failed stop is not shown as done", async () => {
    h.error = { code: "XX000" };
    await expect(stopTextingRemindersAction()).rejects.toThrow("texting_reminders_not_stopped");
  });
});
