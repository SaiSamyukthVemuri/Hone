import { beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ rpc: vi.fn(), read: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: async () => ({ practitioner: { id: "p1", active: true, role: "owner" }, studio: { id: "s1" } }) }));
vi.mock("@/lib/supabase/server", () => {
  const q = { select: () => q, eq: () => q, maybeSingle: h.read };
  return { createClient: async () => ({ from: () => q, rpc: h.rpc }) };
});

const { editSessionStartedAtAction } = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/actions");
const { GENERIC_SESSION_COMMAND_ERROR } = await import("@/lib/sessions/session-command-errors");
const save = () => {
  const f = new FormData();
  for (const [k, v] of Object.entries({ session_id: "v1", client_id: "c1", new_started_at: "2026-11-02T15:00:00.000Z", expected_started_at: "2026-11-02T14:00:00.000Z" })) f.set(k, v);
  return editSessionStartedAtAction(f);
};
beforeEach(() => { h.rpc.mockReset().mockResolvedValue({ error: null }); h.read.mockReset(); });

it.each([
  ["the read fails", { data: null, error: { code: "08006" } }],
  ["the visit is not this client's", { data: null, error: null }],
])("does not change the start time when %s", async (_label, answer) => {
  h.read.mockResolvedValue(answer);
  expect(await save()).toEqual({ ok: false, error: GENERIC_SESSION_COMMAND_ERROR });
  expect(h.rpc).not.toHaveBeenCalled();
});

it("changes it on a live visit", async () => {
  h.read.mockResolvedValue({ data: { id: "v1", deleted_at: null }, error: null });
  expect(await save()).toMatchObject({ ok: true });
  expect(h.rpc).toHaveBeenCalledOnce();
});
