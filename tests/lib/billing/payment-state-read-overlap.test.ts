import { describe, expect, it, vi } from "vitest";

// PERF-02. The settlement, free-visit and billed reads need only the appointment
// ids, so they must be in flight while the sessions read is still pending, not
// queued behind the sessions -> attempts pair. Each Supabase call costs about
// 50 ms in production, so every wave they wait is user-visible on the owner
// dashboard. The transaction-truth rule must still decide first: a failed
// sessions read is "unavailable" for every appointment even though the other
// reads ran.

const h = vi.hoisted(() => ({
  queried: [] as string[],
  releaseSessions: null as null | (() => void),
  sessionsFail: false,
}));

vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => true }));

function fakeClient() {
  return {
    from: (table: string) => {
      const q: Record<string, unknown> = {};
      for (const m of ["select", "order", "is", "not", "limit", "eq", "in", "gte", "lt", "lte", "gt"]) q[m] = () => q;
      q.then = (resolve: (v: { data: unknown; error: unknown }) => unknown) => {
        h.queried.push(table);
        if (table !== "sessions") return resolve({ data: [], error: null });
        return new Promise<void>((release) => {
          h.releaseSessions = release;
        }).then(() =>
          resolve(
            h.sessionsFail
              ? { data: null, error: { code: "57014" } }
              : { data: [], error: null },
          ),
        );
      };
      return q;
    },
  };
}

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => fakeClient() }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => fakeClient() }));

const { getAppointmentPaymentStates } = await import("@/lib/billing/appointment-payment-state");

async function untilSessionsPending() {
  for (let i = 0; i < 50 && h.releaseSessions === null; i += 1) await new Promise((r) => setTimeout(r, 0));
  // Let the reads started alongside it reach their first query.
  for (let i = 0; i < 20; i += 1) await new Promise((r) => setTimeout(r, 0));
}

describe("payment-state reads overlap the sessions read", () => {
  it("issues the settlement, free-visit and billed reads before the sessions read resolves", async () => {
    h.queried = [];
    h.releaseSessions = null;
    h.sessionsFail = false;
    const result = getAppointmentPaymentStates("studio-1", ["appt-1"], "America/Toronto", true);
    await untilSessionsPending();

    expect(h.queried).toContain("appointment_settlements");
    expect(h.queried).toContain("appointments");
    expect(h.queried).toContain("visit_bills");

    h.releaseSessions!();
    await result;
  });

  it("a failed sessions read is still unavailable for every appointment", async () => {
    h.queried = [];
    h.releaseSessions = null;
    h.sessionsFail = true;
    const result = getAppointmentPaymentStates("studio-1", ["appt-1", "appt-2"], "America/Toronto", true);
    await untilSessionsPending();
    h.releaseSessions!();

    const states = await result;
    expect(states.get("appt-1")).toBe("unavailable");
    expect(states.get("appt-2")).toBe("unavailable");
  });
});
