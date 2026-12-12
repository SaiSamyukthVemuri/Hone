import { beforeEach, describe, expect, it, vi } from "vitest";
import { revalidatePath } from "next/cache";
const S = vi.hoisted(() => ({ next: { kind: "ok", value: "changed" } as { kind: string; value?: string } }));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: "11111111-1111-4111-8111-111111111111", email: "op@example.invalid" } } }) } }) }));
vi.mock("@/lib/admin", () => ({ isAdmin: (u: { email?: string | null } | null | undefined) => u?.email === "op@example.invalid" }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => { throw new Error("no real client"); } }));
vi.mock("@/lib/rollouts/admin-commands", async (orig) => {
  const real = await orig<typeof import("@/lib/rollouts/admin-commands")>();
  return {
    ...real,
    setRolloutMode: vi.fn(async () => S.next),
    addPilotStudio: vi.fn(async () => S.next),
    removePilotStudio: vi.fn(async () => S.next),
    logBlockedAttempt: vi.fn(async () => undefined),
  };
});
import { addPilotStudioAction, removePilotStudioAction, setRolloutModeAction } from "@/app/admin/rollouts/actions";
import { addPilotStudio, removePilotStudio, setRolloutMode, type RolloutRpc } from "@/lib/rollouts/admin-commands";
const realCommands = await vi.importActual<typeof import("@/lib/rollouts/admin-commands")>("@/lib/rollouts/admin-commands");
const form = (o: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.set(k, v); return f; };
const STUDIO = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ACTOR = { userId: "11111111-1111-4111-8111-111111111111", email: "op@example.invalid" };
const ACTIONS: Array<[string, () => Promise<{ ok: boolean; message: string }>]> = [
  ["set mode", () => setRolloutModeAction(form({ mode: "all", confirm: "ALL STUDIOS" }))],
  ["add pilot studio", () => addPilotStudioAction(form({ studioId: STUDIO }))],
  ["remove pilot studio", () => removePilotStudioAction(form({ studioId: STUDIO }))],
];
beforeEach(() => { S.next = { kind: "ok", value: "changed" }; vi.mocked(revalidatePath).mockClear(); });
describe("the three actions tell UNKNOWN from REFUSED", () => {
  for (const [name, run] of ACTIONS) {
    it(`${name}: an UNKNOWN outcome says the result is unknown, to reload and check, and never 'Nothing changed'`, async () => {
      S.next = { kind: "unknown" };
      const r = await run();
      expect(r.ok).toBe(false);
      expect(r.message).toMatch(/UNKNOWN/);
      expect(r.message).toMatch(/Reload/);
      expect(r.message).not.toMatch(/nothing changed/i);
    });
    it(`${name}: an UNKNOWN outcome revalidates the page, so the reload the message asks for shows the real state`, async () => {
      S.next = { kind: "unknown" };
      await run();
      expect(revalidatePath).toHaveBeenCalledWith("/admin/rollouts");
    });
    it(`${name}: a REFUSAL changed nothing, so it does not revalidate`, async () => {
      S.next = { kind: "refused" };
      await run();
      expect(revalidatePath).not.toHaveBeenCalled();
    });
    it(`${name}: a definitive REFUSAL may say nothing changed`, async () => {
      S.next = { kind: "refused" };
      const r = await run();
      expect(r.ok).toBe(false);
      expect(r.message).toMatch(/Nothing changed/);
      expect(r.message).not.toMatch(/UNKNOWN/);
    });
  }
});
describe("the commands classify what came back", () => {
  const real = realCommands;
  const rpcOf = (r: () => Promise<{ data: unknown; error: { message?: string; code?: string } | null }>): RolloutRpc => () => r();
  const cases: Array<[string, RolloutRpc, "ok" | "refused" | "unknown"]> = [
    ["an answer string", rpcOf(async () => ({ data: "changed", error: null })), "ok"],
    ["a call that throws (network or timeout)", rpcOf(async () => { throw new Error("fetch failed"); }), "unknown"],
    ["an error with no code (gateway, timeout)", rpcOf(async () => ({ data: null, error: { message: "upstream request timeout" } })), "unknown"],
    ["a connection-class error code (08006)", rpcOf(async () => ({ data: null, error: { message: "connection failure", code: "08006" } })), "unknown"],
    ["a server-side error code (XX000)", rpcOf(async () => ({ data: null, error: { message: "internal", code: "XX000" } })), "unknown"],
    ["no error but an answer that is not a string", rpcOf(async () => ({ data: null, error: null })), "unknown"],
    ["the database's own refusal (23514)", rpcOf(async () => ({ data: null, error: { message: "platform rollout: unknown mode", code: "23514" } })), "refused"],
    ["a privilege refusal (42501)", rpcOf(async () => ({ data: null, error: { message: "permission denied for function", code: "42501" } })), "refused"],
    ["an invalid-parameter refusal (22023)", rpcOf(async () => ({ data: null, error: { message: "invalid parameter value", code: "22023" } })), "refused"],
    ["a raised exception (P0001)", rpcOf(async () => ({ data: null, error: { message: "platform rollout: unknown key", code: "P0001" } })), "refused"],
    ["an error whose code is in no refusal class (57014 query canceled)", rpcOf(async () => ({ data: null, error: { message: "canceling statement due to statement timeout", code: "57014" } })), "unknown"],
  ];
  for (const [label, rpc, kind] of cases) {
    it(`${label} is ${kind} for set, add and remove alike`, async () => {
      for (const out of [await real.setRolloutMode("charting_new_view_xcell", "pilot", ACTOR, rpc), await real.addPilotStudio("charting_new_view_xcell", STUDIO, ACTOR, rpc), await real.removePilotStudio("charting_new_view_xcell", STUDIO, ACTOR, rpc)]) {
        expect(out.kind).toBe(kind);
      }
    });
  }
  it("each command sends the key it was given, with the same arguments the charting rollout always sent", async () => {
    const seen: Array<[string, Record<string, unknown>]> = [];
    const rpc: RolloutRpc = async (fn, args) => { seen.push([fn, args]); return { data: "changed", error: null }; };
    for (const key of ["charting_new_view_xcell", "machine_switches"] as const) {
      await real.setRolloutMode(key, "pilot", ACTOR, rpc);
      await real.addPilotStudio(key, STUDIO, ACTOR, rpc);
      await real.removePilotStudio(key, STUDIO, ACTOR, rpc);
    }
    const actor = { p_actor_user_id: ACTOR.userId, p_actor_email: ACTOR.email };
    expect(seen).toEqual([
      ["set_platform_rollout_mode", { p_key: "charting_new_view_xcell", p_mode: "pilot", ...actor }],
      ["add_platform_rollout_studio", { p_key: "charting_new_view_xcell", p_studio: STUDIO, ...actor }],
      ["remove_platform_rollout_studio", { p_key: "charting_new_view_xcell", p_studio: STUDIO, ...actor }],
      ["set_platform_rollout_mode", { p_key: "machine_switches", p_mode: "pilot", ...actor }],
      ["add_platform_rollout_studio", { p_key: "machine_switches", p_studio: STUDIO, ...actor }],
      ["remove_platform_rollout_studio", { p_key: "machine_switches", p_studio: STUDIO, ...actor }],
    ]);
  });
  it("the mocked module is not the one under test (guard against testing the mock)", () => {
    expect(setRolloutMode).not.toBe(real.setRolloutMode);
    expect(addPilotStudio).not.toBe(real.addPilotStudio);
    expect(removePilotStudio).not.toBe(real.removePilotStudio);
  });
});
