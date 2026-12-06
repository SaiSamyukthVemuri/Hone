import { describe, it, expect, vi, beforeEach } from "vitest";

const rpcCalls: Array<{ args: Record<string, unknown> }> = [];

function rpcResponse(args: Record<string, unknown>) {
  const isNewCommand =
    "p_presented_policy_hash" in args || "p_acknowledged_policy" in args;
  if (isNewCommand) {
    return {
      data: null,
      error: {
        code: "PGRST202",
        message:
          "Could not find the function public.public_cancel_appointment_with_token(...) in the schema cache",
      },
    };
  }
  return {
    data: [{ result: "cancelled", appointment_id: "appt-1", studio_id: "studio-1" }],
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

describe("B7 — OLD DB + NEW APP fails closed", () => {
  it("PGRST202 refuses, and NEVER calls the legacy five-argument command", async () => {
    const res = await publicCancelAppointmentAction(fd());

    expect(res.ok).toBe(false);

    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0].args).toHaveProperty("p_presented_policy_hash");
    expect(rpcCalls[0].args).toHaveProperty("p_acknowledged_policy");

    const legacyCalls = rpcCalls.filter(
      (c) => !("p_presented_policy_hash" in c.args) && !("p_acknowledged_policy" in c.args),
    );
    expect(legacyCalls, "the legacy mutating command must never be invoked").toHaveLength(0);
  });

  it("leaks neither the deployment state nor that the token resolved", async () => {
    const res = await publicCancelAppointmentAction(fd());
    expect(res.ok).toBe(false);
    if (res.ok === false) {
      expect(res.error).not.toMatch(/PGRST|schema cache|function|deploy|migration/i);
      expect(res.code).toBeUndefined();
    }
  });
});
