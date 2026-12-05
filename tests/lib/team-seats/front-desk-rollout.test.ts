import { beforeEach, describe, expect, it, vi } from "vitest";

// HON-44: the Team page decides whether to OFFER a receptionist invitation from the same switch the database guard reads
// (platform_rollout_enabled_for('front_desk', studio)). The database stays the authority, so a failed read never hides the option.

const db = vi.hoisted(() => ({
  result: { data: null as unknown, error: null as { message?: string } | null },
  throws: false,
  calls: [] as Array<[string, Record<string, unknown>]>,
}));

vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    rpc: async (fn: string, args: Record<string, unknown>) => {
      db.calls.push([fn, args]);
      if (db.throws) throw new Error("network");
      return db.result;
    },
  }),
}));

const { readReceptionistInvites } = await import("@/lib/team-seats/front-desk-rollout");

beforeEach(() => {
  db.result = { data: null, error: null };
  db.throws = false;
  db.calls = [];
});

describe("readReceptionistInvites", () => {
  it("reads the front_desk switch for exactly the given studio", async () => {
    db.result = { data: true, error: null };
    await readReceptionistInvites("studio-1");
    expect(db.calls).toEqual([["platform_rollout_enabled_for", { p_key: "front_desk", p_studio: "studio-1" }]]);
  });

  it("switched on: available", async () => {
    db.result = { data: true, error: null };
    expect(await readReceptionistInvites("studio-1")).toBe("available");
  });

  it("switched off: off", async () => {
    db.result = { data: false, error: null };
    expect(await readReceptionistInvites("studio-1")).toBe("off");
  });

  it("fails OPEN: an error, a non-boolean answer or a throw is unknown, never off", async () => {
    db.result = { data: null, error: { message: "boom" } };
    expect(await readReceptionistInvites("studio-1")).toBe("unknown");
    db.result = { data: "true", error: null };
    expect(await readReceptionistInvites("studio-1")).toBe("unknown");
    db.throws = true;
    expect(await readReceptionistInvites("studio-1")).toBe("unknown");
  });
});
