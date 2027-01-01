import { beforeEach, describe, expect, it, vi } from "vitest";

// #2326 follow-up (a): the action links a walk-in chart to a visit through link_chart_to_appointment (0516) in the
// owner's own session. The studio comes from the server, never the form, and every refusal is a sentence.
const ctx = vi.hoisted(() => ({
  role: "owner",
  rpc: vi.fn(),
  revalidate: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: ctx.revalidate }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: ctx.rpc }) }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({
    practitioner: { id: "p1", role: ctx.role },
    studio: { id: "studio-1" },
  }),
}));

const { linkChartToVisitAction } = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/link-visit-actions");

const form = (extra: Record<string, string> = {}) => {
  const f = new FormData();
  f.set("client_id", "c1");
  f.set("session_id", "s1");
  f.set("appointment_id", "a1");
  for (const [k, v] of Object.entries(extra)) f.set(k, v);
  return f;
};

beforeEach(() => {
  ctx.role = "owner";
  ctx.rpc.mockReset();
  ctx.revalidate.mockReset();
});

describe("linkChartToVisitAction", () => {
  it("links through the command with the server's studio and refreshes the chart", async () => {
    ctx.rpc.mockResolvedValue({ data: "linked", error: null });
    expect(await linkChartToVisitAction(null, form({ studio_id: "studio-evil" }))).toEqual({ ok: true });
    expect(ctx.rpc).toHaveBeenCalledWith("link_chart_to_appointment", {
      p_studio_id: "studio-1",
      p_session_id: "s1",
      p_appointment_id: "a1",
    });
    expect(ctx.revalidate).toHaveBeenCalledWith("/clients/c1/sessions/s1");
  });

  it("turns a refusal code into its sentence", async () => {
    ctx.rpc.mockResolvedValue({ data: "appointment_has_chart", error: null });
    const r = await linkChartToVisitAction(null, form());
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).not.toMatch(/_/);
    expect(ctx.revalidate).not.toHaveBeenCalled();
  });

  it("refuses a non-owner before calling the command", async () => {
    ctx.role = "practitioner";
    const r = await linkChartToVisitAction(null, form());
    expect(r.ok).toBe(false);
    expect(ctx.rpc).not.toHaveBeenCalled();
  });

  it("refuses missing ids without calling the command", async () => {
    const f = form();
    f.delete("appointment_id");
    expect((await linkChartToVisitAction(null, f)).ok).toBe(false);
    expect(ctx.rpc).not.toHaveBeenCalled();
  });

  it("a database error is a plain refusal with no detail", async () => {
    ctx.rpc.mockResolvedValue({ data: null, error: { code: "PGRST202", message: "Could not find the function" } });
    const r = await linkChartToVisitAction(null, form());
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).not.toMatch(/PGRST|function/);
  });
});
