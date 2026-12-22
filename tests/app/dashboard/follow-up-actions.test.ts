import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ role: "owner", paths: [] as string[] }));
const rpc = vi.hoisted(() => vi.fn(async (..._a: unknown[]): Promise<{ data: unknown; error: unknown }> => ({ data: { ok: true, changed: true }, error: null })));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/queries", () => ({ requirePractitionerWithStudio: async () => ({ practitioner: { role: h.role }, studio: { id: "studio-1", timezone: "America/Toronto" } }) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));
vi.mock("next/cache", () => ({ revalidatePath: (p: string) => void h.paths.push(p) }));
const { deferFollowUpAction, dismissFollowUpAction, restoreFollowUpAction } = await import("@/app/(app)/dashboard/capacity/follow-up-actions");

const C = "0b0e6c1e-0000-4000-8000-000000000001";
beforeEach(() => {
  vi.stubEnv("HONE_DASHBOARD_DISMISSALS_ENABLED", "true");
  vi.useFakeTimers({ now: new Date("2026-12-23T03:00:00Z"), toFake: ["Date"] });
  h.role = "owner";
  h.paths = [];
  rpc.mockClear();
});

describe("follow-up actions", () => {
  it("refuse anyone but the owner before the database is called", async () => {
    h.role = "practitioner";
    for (const r of [await dismissFollowUpAction(C, "v1c0"), await deferFollowUpAction(C, "v1c0", "two_weeks"), await restoreFollowUpAction(C)]) expect(r).toEqual({ ok: false, code: "refused" });
    expect(rpc).not.toHaveBeenCalled();
  });
  it("refuse a malformed client, stamp or choice", async () => {
    for (const r of [await dismissFollowUpAction("nope", "v1c0"), await dismissFollowUpAction(C, "off.v1c0"), await deferFollowUpAction(C, "v1c0", "2027-01-01"), await restoreFollowUpAction(null)]) expect(r).toEqual({ ok: false, code: "invalid_item" });
    expect(rpc).not.toHaveBeenCalled();
  });
  it("the server works out the return day, on the studio's calendar", async () => {
    await deferFollowUpAction(C, "v3c1", "two_weeks");
    expect(rpc).toHaveBeenCalledWith("dismiss_attention_item", { p_studio: "studio-1", p_item_key: `follow_up:${C}`, p_instance_token: "later.2027-01-05.v3c1" });
    expect(h.paths).toContain("/dashboard/capacity");
  });
  it("dismiss and put back use the owner's own reminder store", async () => {
    await dismissFollowUpAction(C, "v3c1");
    await restoreFollowUpAction(C);
    expect(rpc).toHaveBeenNthCalledWith(1, "dismiss_attention_item", { p_studio: "studio-1", p_item_key: `follow_up:${C}`, p_instance_token: "off.v3c1" });
    expect(rpc).toHaveBeenNthCalledWith(2, "restore_attention_item", { p_studio: "studio-1", p_item_key: `follow_up:${C}` });
  });
  it("a database failure is a failure, and an unset switch saves nothing", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { code: "XX000" } });
    expect(await dismissFollowUpAction(C, "v1c0")).toEqual({ ok: false, code: "unavailable" });
    vi.stubEnv("HONE_DASHBOARD_DISMISSALS_ENABLED", "");
    rpc.mockClear();
    expect(await dismissFollowUpAction(C, "v1c0")).toEqual({ ok: false, code: "unavailable" });
    expect(rpc).not.toHaveBeenCalled();
    expect(h.paths).toEqual([]);
  });
});
