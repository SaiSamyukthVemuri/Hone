import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ role: "owner", paths: [] as string[], rows: [] as Array<Record<string, unknown>>, readError: null as unknown, filters: [] as unknown[][] }));
const rpc = vi.hoisted(() => vi.fn(async (..._a: unknown[]): Promise<{ data: unknown; error: unknown }> => ({ data: { ok: true, changed: true }, error: null })));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/queries", () => ({ requirePractitionerWithStudio: async () => ({ practitioner: { role: h.role }, studio: { id: "studio-1", timezone: "America/Toronto" } }) }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc,
    from: () => {
      const q: Record<string, unknown> = { then: (done: (v: unknown) => unknown) => Promise.resolve({ data: h.readError ? null : h.rows, error: h.readError }).then(done) };
      for (const m of ["select", "eq", "is", "in"]) q[m] = (...a: unknown[]) => (h.filters.push([m, ...a]), q);
      return q;
    },
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: (p: string) => void h.paths.push(p) }));
const { keepSeparateAction, reviewAgainAction } = await import("@/app/(app)/clients/duplicates/actions");

const A = "0b0e6c1e-0000-4000-8000-000000000001";
const B = "0b0e6c1e-0000-4000-8000-000000000002";
const KEY = `duplicate:${A}:${B}`;
const row = (id: string, over = {}) => ({ id, name: id, phone: "4165550100", sms_phone: "+14165550100", email: null, date_of_birth: null, created_at: "2026-01-01", ...over });

beforeEach(() => {
  vi.stubEnv("HONE_DASHBOARD_DISMISSALS_ENABLED", "true");
  Object.assign(h, { role: "owner", paths: [], rows: [row(A), row(B)], readError: null, filters: [] });
  rpc.mockClear();
});

describe("Keep separate", () => {
  it("refuses anyone but the owner before the database is touched", async () => {
    h.role = "practitioner";
    for (const r of [await keepSeparateAction(A, B, "phone"), await reviewAgainAction(A, B)]) expect(r).toEqual({ ok: false, code: "refused" });
    expect(h.filters).toEqual([]);
    expect(rpc).not.toHaveBeenCalled();
  });
  it("refuses a malformed pair or token", async () => {
    for (const r of [await keepSeparateAction(A, A, "phone"), await keepSeparateAction(A, "x", "phone"), await keepSeparateAction(A, B, "anything"), await reviewAgainAction(A, null)]) expect(r).toEqual({ ok: false, code: "invalid_item" });
    expect(rpc).not.toHaveBeenCalled();
  });
  it("remembers the pair in the owner's own store, in this studio, and changes no client", async () => {
    expect(await keepSeparateAction(B, A, "phone")).toEqual({ ok: true });
    expect(h.filters).toContainEqual(["eq", "studio_id", "studio-1"]);
    expect(rpc.mock.calls).toEqual([["dismiss_attention_item", { p_studio: "studio-1", p_item_key: KEY, p_instance_token: "phone" }]]);
    expect(h.paths).toContain("/clients/duplicates");
  });
  it("saves nothing when the records now match on more than the owner saw, or no longer match", async () => {
    h.rows = [row(A, { date_of_birth: "1990-01-02" }), row(B, { date_of_birth: "1990-01-02" })];
    expect(await keepSeparateAction(A, B, "phone")).toEqual({ ok: false, code: "changed" });
    h.rows = [row(A, { email: "a@example.com" }), row(B, { pending_email: "a@example.com", first_visit_isolated_at: "2026-12-20", first_visit_match_client_id: A })];
    expect(await keepSeparateAction(A, B, "phone")).toEqual({ ok: false, code: "changed" });
    h.rows = [row(A)];
    expect(await keepSeparateAction(A, B, "phone")).toEqual({ ok: false, code: "changed" });
    expect(rpc).not.toHaveBeenCalled();
    expect(h.paths).toEqual(Array(3).fill("/clients/duplicates"));
  });
  it("a failed read, a failed save or an unset switch is a failure", async () => {
    h.readError = { code: "XX000" };
    expect(await keepSeparateAction(A, B, "phone")).toEqual({ ok: false, code: "unavailable" });
    h.readError = null;
    rpc.mockResolvedValueOnce({ data: null, error: { code: "XX000" } });
    expect(await keepSeparateAction(A, B, "phone")).toEqual({ ok: false, code: "unavailable" });
    vi.stubEnv("HONE_DASHBOARD_DISMISSALS_ENABLED", "");
    rpc.mockClear();
    for (const r of [await keepSeparateAction(A, B, "phone"), await reviewAgainAction(A, B)]) expect(r).toEqual({ ok: false, code: "unavailable" });
    expect(rpc).not.toHaveBeenCalled();
    expect(h.paths).toEqual([]);
  });
  it("Review again restores the same key whichever way round it is sent", async () => {
    expect(await reviewAgainAction(B, A)).toEqual({ ok: true });
    expect(rpc).toHaveBeenCalledWith("restore_attention_item", { p_studio: "studio-1", p_item_key: KEY });
  });
});
