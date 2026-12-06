import { describe, it, expect, vi, beforeEach } from "vitest";

const rpcCalls: Array<{ args: Record<string, unknown> }> = [];

function rpcResponse(_args: Record<string, unknown>) {
  return {
    data: [
      {
        result: "policy_changed",
        appointment_id: "appt-1",
        studio_id: "studio-1",
        policy_acknowledgement_id: null,
      },
    ],
    error: null,
  };
}

vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    rpc: async (_name: string, args: Record<string, unknown>) => {
      rpcCalls.push({ args });
      return rpcResponse(args);
    },
    from: () => {
      const q: Record<string, unknown> = {};
      q.select = () => q;
      q.eq = () => q;
      q.order = () => q;
      q.limit = () => q;
      q.maybeSingle = async () => ({
        data: {
          id: "appt-1",
          cancellation_token_hash: "b".repeat(64),
          studio: { cancellation_policy_text: "P", no_show_policy_text: null },
          studio_id: "studio-1",
          status: "confirmed",
          starts_at: new Date(Date.now() + 86_400_000).toISOString(),
        },
        error: null,
      });
      q.insert = async () => {
        throw new Error("B7: the action must not write during an old-DB skew");
      };
      q.update = () => {
        throw new Error("B7: the action must not write during an old-DB skew");
      };
      return q;
    },
  }),
}));

vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-forwarded-for": "203.0.113.7" }),
}));

vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));

vi.mock("@/lib/rate-limit/public", () => ({
  limitTokenRoute: async () => ({ allowed: true }),
  RATE_LIMIT_MESSAGE: "rate limited",
}));

vi.mock("@/lib/booking/tokens", async (orig) => {
  const actual = (await orig()) as Record<string, unknown>;
  return {
    ...actual,
    verifyCancellationToken: () => ({ ok: true, appointment_id: "appt-1" }),
  };
});

import { publicCancelAppointmentAction } from "@/app/cancel/[token]/actions";

function fd(): FormData {
  const f = new FormData();
  f.set("token", "raw-token");
  f.set("reason", "schedule_changed");
  f.set("acknowledged_policy", "true");
  f.set("presented_policy_hash", "a".repeat(64));
  return f;
}

beforeEach(() => {
  rpcCalls.length = 0;
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
});

describe("B7 — the action defers to the database on policy", () => {
  it("a no-policy render + a policy added since => policy_changed reaches the caller", async () => {
    const f = new FormData();
    f.set("token", "raw-token");
    f.set("reason", "schedule_changed");
    f.set("presented_policy_hash", "e".repeat(64));

    const res = await publicCancelAppointmentAction(f);

    expect(rpcCalls, "the action must call the command, not pre-empt it").toHaveLength(1);
    expect(rpcCalls[0].args.p_acknowledged_policy).toBe(false);
    expect(rpcCalls[0].args.p_presented_policy_hash).toBe("e".repeat(64));

    expect(res.ok).toBe(false);
    if (res.ok === false) {
      expect(res.code).toBe("policy_changed");
      expect(res.error).toMatch(/policies changed while you were on this page/i);
      expect(res.error).not.toMatch(/must acknowledge|acknowledge the/i);
    }
  });

  it("does not read the studio policy itself before calling the command", async () => {
    const f = new FormData();
    f.set("token", "raw-token");
    f.set("reason", "schedule_changed");
    f.set("presented_policy_hash", "e".repeat(64));
    await publicCancelAppointmentAction(f);
    expect(rpcCalls).toHaveLength(1);
  });
});
