import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";

// HON-196: the admin "Record as paid" action. The Stripe check and the database command live in lib/billing/repair-failed-charge
// (tests/lib/billing/repair-failed-charge.test.ts); this file pins who may call it and what it records.
const S = vi.hoisted(() => ({
  user: null as null | { id: string; email: string | null },
  admins: ["op@example.invalid"],
  repairs: [] as Array<Record<string, unknown>>,
  repairReply: { outcome: "repaired", receipt: "sent" } as Record<string, unknown>,
  repairError: null as unknown,
  alertError: null as unknown,
  alertRows: [] as Array<{ id: string }>,
  resolved: [] as Array<{ id: string; payload: Record<string, unknown>; filters: Array<[string, unknown]> }>,
  audit: [] as Array<Record<string, unknown>>,
  redirects: [] as string[],
}));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    S.redirects.push(url);
  },
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: S.user } }) } }),
}));
vi.mock("@/lib/admin", () => ({
  isAdmin: (u: { email?: string | null } | null | undefined) => !!u?.email && S.admins.includes(u.email),
}));
vi.mock("@/lib/billing/repair-failed-charge", () => ({
  repairFailedCharge: async (args: Record<string, unknown>) => {
    S.repairs.push(args);
    if (S.repairError) throw S.repairError;
    return S.repairReply;
  },
}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from(table: string) {
      expect(table).toBe("ops_alerts");
      let payload: Record<string, unknown> = {};
      const filters: Array<[string, unknown]> = [];
      const q: Record<string, unknown> = {};
      q.update = (p: Record<string, unknown>) => {
        payload = p;
        return q;
      };
      q.select = () => q;
      for (const m of ["eq", "is"]) {
        q[m] = (col: string, v: unknown) => {
          filters.push([`${m}:${col}`, v]);
          return q;
        };
      }
      q.then = (resolve: (v: unknown) => void) => {
        S.resolved.push({ id: String(filters.find(([k]) => k === "eq:id")?.[1]), payload, filters });
        resolve({ data: S.alertError ? null : S.alertRows, error: S.alertError });
      };
      return q;
    },
  }),
}));
vi.mock("@/lib/audit/admin-actions", () => ({
  logAdminAction: async (e: Record<string, unknown>) => {
    S.audit.push(e);
  },
}));

const { repairFailedChargeAction } = await import("@/app/admin/payments/manual-review/actions");

const ATTEMPT = "33333333-3333-4333-8333-333333333333";
const ALERT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ADMIN = { id: "11111111-1111-4111-8111-111111111111", email: "op@example.invalid" };
const form = (o: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(o)) f.set(k, v);
  return f;
};
const good = () => form({ attempt_id: ATTEMPT, alert_id: ALERT, reason: "Checked in Stripe: paid, not refunded, visit open" });

beforeEach(() => {
  S.user = ADMIN;
  S.repairs = [];
  S.repairReply = { outcome: "repaired", receipt: "sent" };
  S.repairError = null;
  S.alertError = null;
  S.alertRows = [{ id: ALERT }];
  S.resolved = [];
  S.audit = [];
  S.redirects = [];
});

describe("repairFailedChargeAction: only a platform operator", () => {
  it("a signed-in non-operator is refused, logged as blocked, and nothing is repaired", async () => {
    S.user = { id: "22222222-2222-4222-8222-222222222222", email: "someone@example.invalid" };
    await expect(repairFailedChargeAction(good())).rejects.toThrow("Not authorized.");
    expect(S.repairs).toEqual([]);
    expect(S.resolved).toEqual([]);
    expect(S.audit.map((a) => a.outcome)).toEqual(["blocked"]);
  });

  it("no session: refused, nothing repaired", async () => {
    S.user = null;
    await expect(repairFailedChargeAction(good())).rejects.toThrow("Not authorized.");
    expect(S.repairs).toEqual([]);
  });

  it("the operator check comes before any repair (source order)", () => {
    const src = readFileSync("app/admin/payments/manual-review/actions.ts", "utf8");
    expect(src.indexOf("isAdmin(user)")).toBeGreaterThan(-1);
    expect(src.indexOf("isAdmin(user)")).toBeLessThan(src.indexOf("repairFailedCharge("));
  });
});

describe("repairFailedChargeAction: input", () => {
  it.each([
    ["an attempt id that is not a uuid", { attempt_id: "nope", alert_id: ALERT, reason: "r" }],
    ["an alert id that is not a uuid", { attempt_id: ATTEMPT, alert_id: "x'; drop", reason: "r" }],
    ["no reason", { attempt_id: ATTEMPT, alert_id: ALERT, reason: "   " }],
  ])("%s goes back with invalid_input and repairs nothing", async (_l, f) => {
    await repairFailedChargeAction(form(f));
    expect(S.repairs).toEqual([]);
    expect(S.redirects).toEqual(["/admin/payments/manual-review?chargeRepair=invalid_input"]);
  });

  it("the operator's own id is the recorded repairer, and the reason is trimmed and bounded", async () => {
    await repairFailedChargeAction(form({ attempt_id: ATTEMPT, alert_id: ALERT, reason: `  ${"x".repeat(600)}  ` }));
    expect(S.repairs).toEqual([{ attemptId: ATTEMPT, operatorId: ADMIN.id, reason: "x".repeat(500) }]);
  });
});

describe("repairFailedChargeAction: what it records", () => {
  it("repaired: resolves exactly that open alert with a note, logs a succeeded audit event, and returns with the fixed code", async () => {
    await repairFailedChargeAction(good());
    expect(S.resolved).toHaveLength(1);
    expect(S.resolved[0].id).toBe(ALERT);
    expect(S.resolved[0].filters).toContainEqual(["is:resolved_at", null]);
    expect(S.resolved[0].filters).toContainEqual(["eq:event", "payment_intent_succeeded_local_terminal_mismatch"]);
    expect(S.resolved[0].filters, "the alert closed must be the one for the repaired attempt").toContainEqual(["eq:safe_details->>attempt_id", ATTEMPT]);
    expect(String(S.resolved[0].payload.resolution_note)).toMatch(/Recorded as paid/);
    expect(S.audit).toEqual([
      expect.objectContaining({ action: "payment_charge_repaired", outcome: "succeeded", targetType: "payment_charge_attempt", targetId: ATTEMPT, actorUserId: ADMIN.id }),
    ]);
    expect(S.redirects).toEqual(["/admin/payments/manual-review?chargeRepair=repaired"]);
  });

  it("repaired but no receipt sent: the operator is told to send it by hand, never that it was sent", async () => {
    S.repairReply = { outcome: "repaired", receipt: "not_sent" };
    await repairFailedChargeAction(good());
    expect(S.resolved).toHaveLength(1);
    expect(S.redirects).toEqual(["/admin/payments/manual-review?chargeRepair=repaired_no_receipt"]);
  });

  it("repaired with receipt delivery uncertain: the operator is told not to resend, and the audit records it", async () => {
    S.repairReply = { outcome: "repaired", receipt: "uncertain" };
    await repairFailedChargeAction(good());
    expect(S.resolved).toHaveLength(1);
    expect(S.audit.map((a) => (a.metadata as Record<string, unknown>).receipt)).toEqual(["uncertain"]);
    expect(S.redirects).toEqual(["/admin/payments/manual-review?chargeRepair=repaired_receipt_uncertain"]);
  });

  it("repaired with receipt delivery uncertain and the alert left open", async () => {
    S.repairReply = { outcome: "repaired", receipt: "uncertain" };
    S.alertRows = [];
    await repairFailedChargeAction(good());
    expect(S.redirects).toEqual(["/admin/payments/manual-review?chargeRepair=repaired_receipt_uncertain_alert_open"]);
  });

  it("an alert update that errors is recorded in the audit event, not hidden", async () => {
    S.alertError = { code: "57014", message: "timeout" };
    await repairFailedChargeAction(good());
    expect(S.audit.map((a) => (a.metadata as Record<string, unknown>).alert_resolved)).toEqual([false]);
  });

  it("an alert update that matches no row is recorded as not resolved, and the operator is told to close it by hand", async () => {
    S.alertRows = [];
    await repairFailedChargeAction(good());
    expect(S.audit.map((a) => (a.metadata as Record<string, unknown>).alert_resolved)).toEqual([false]);
    expect(S.redirects).toEqual(["/admin/payments/manual-review?chargeRepair=repaired_alert_open"]);
  });

  it("already_repaired also closes the alert; it is not a failure", async () => {
    S.repairReply = { outcome: "already_repaired" };
    await repairFailedChargeAction(good());
    expect(S.resolved).toHaveLength(1);
    expect(S.redirects).toEqual(["/admin/payments/manual-review?chargeRepair=already_repaired"]);
  });

  it.each(["not_failed", "identity_mismatch", "collected_elsewhere", "billed_after_failure", "exceeds_balance", "stripe_not_paid", "stripe_refunded", "stripe_disputed", "stripe_unreadable", "not_found", "refused"])(
    "%s: the alert stays open, the audit says failed, and the operator is told which",
    async (outcome) => {
      S.repairReply = { outcome };
      await repairFailedChargeAction(good());
      expect(S.resolved).toEqual([]);
      expect(S.audit.map((a) => [a.action, a.outcome, (a.metadata as Record<string, unknown>).result])).toEqual([["payment_charge_repaired", "failed", outcome]]);
      expect(S.redirects).toEqual([`/admin/payments/manual-review?chargeRepair=${outcome}`]);
    },
  );

  it("an error is logged as failed and thrown, never shown as a result", async () => {
    S.repairError = new Error("repair_failed_charge_command_failed:57014");
    await expect(repairFailedChargeAction(good())).rejects.toThrow("Could not record the charge as paid.");
    expect(S.resolved).toEqual([]);
    expect(S.audit.map((a) => a.outcome)).toEqual(["failed"]);
    expect(S.redirects).toEqual([]);
  });
});
