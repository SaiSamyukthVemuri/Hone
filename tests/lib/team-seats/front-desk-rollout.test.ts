import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => {
    throw new Error("the test passes its own rpc");
  },
}));

const { readReceptionistInvites, FRONT_DESK_ROLLOUT_KEY } = await import("@/lib/team-seats/front-desk-rollout");

// HON-44: the Team page decides whether to OFFER a receptionist invitation from the same switch the database guard reads
// (platform_rollout_enabled_for('front_desk', studio)). The database stays the authority, so a failed read never hides the option.

type RpcResult = { data: unknown; error: { message?: string } | null };
const rpcReturning = (result: RpcResult | (() => never)) => {
  const calls: Array<[string, Record<string, unknown>]> = [];
  const rpc = async (fn: string, args: Record<string, unknown>) => {
    calls.push([fn, args]);
    return typeof result === "function" ? result() : result;
  };
  return { rpc, calls };
};

describe("readReceptionistInvites", () => {
  it("reads the front_desk switch for exactly the given studio", async () => {
    const { rpc, calls } = rpcReturning({ data: true, error: null });
    await readReceptionistInvites("studio-1", { rpc });
    expect(FRONT_DESK_ROLLOUT_KEY).toBe("front_desk");
    expect(calls).toEqual([["platform_rollout_enabled_for", { p_key: "front_desk", p_studio: "studio-1" }]]);
  });

  it("switched on: available", async () => {
    expect(await readReceptionistInvites("studio-1", rpcReturning({ data: true, error: null }))).toBe("available");
  });

  it("switched off: off", async () => {
    expect(await readReceptionistInvites("studio-1", rpcReturning({ data: false, error: null }))).toBe("off");
  });

  it("fails OPEN: an error, a non-boolean answer or a throw is unknown, never off", async () => {
    expect(await readReceptionistInvites("studio-1", rpcReturning({ data: null, error: { message: "boom" } }))).toBe("unknown");
    expect(await readReceptionistInvites("studio-1", rpcReturning({ data: "true", error: null }))).toBe("unknown");
    expect(
      await readReceptionistInvites(
        "studio-1",
        rpcReturning(() => {
          throw new Error("network");
        }),
      ),
    ).toBe("unknown");
  });
});
