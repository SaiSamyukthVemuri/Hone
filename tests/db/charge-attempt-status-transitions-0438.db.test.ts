import { afterAll, describe, expect, it } from "vitest";
import { adminQuery, asRole, closePool } from "./helpers/harness";
import { cleanupPaymentScenario, seedQuickCheckoutScenario, type PaymentScenario } from "./helpers/payment-seed";

// 0438 (HON-167): launch readiness B5. Each test drives the write the guard must refuse and
// checks the row did not change; each control proves the allowed write still lands.
const studios: string[] = [];
afterAll(async () => {
  for (const id of studios) await cleanupPaymentScenario(id).catch(() => undefined);
  await closePool();
});

const q = async <T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> => (await adminQuery(text, params)).rows as T[];
const refused = (p: Promise<unknown>, message: RegExp) => expect(p).rejects.toMatchObject({ code: "23514", message: expect.stringMatching(message) });

async function scenario(attempt: "ready" | "pending_stripe" | "succeeded" | "failed"): Promise<PaymentScenario & { attemptId: string }> {
  const s = await seedQuickCheckoutScenario({ appointmentStatus: "completed", withSession: true, attempt });
  studios.push(s.studioId);
  const [row] = await q<{ id: string }>(`select id from public.payment_charge_attempts where studio_id = $1`, [s.studioId]);
  return { ...s, attemptId: row.id };
}
const statusOf = async (id: string) => (await q<{ status: string }>(`select status from public.payment_charge_attempts where id = $1`, [id]))[0].status;
const setStatus = (id: string, to: string) => {
  const extra = to === "failed" ? ", failed_at = now()"
    : to === "cancelled" ? ", cancelled_at = now(), cancelled_reason = 'synthetic'"
    : to === "succeeded" ? ", charged_at = now(), stripe_payment_intent_id = coalesce(stripe_payment_intent_id, 'pi_test_' || left(md5(id::text), 16)), stripe_charge_id = coalesce(stripe_charge_id, 'ch_test_' || left(md5(id::text), 16))"
    : "";
  return adminQuery(`update public.payment_charge_attempts set status = '${to}'${extra} where id = $1`, [id]);
};

describe("0438 charge attempt status moves forward only", () => {
  const ALLOWED: Array<[string, string]> = [
    ["ready", "pending_stripe"], ["ready", "succeeded"], ["ready", "failed"], ["ready", "cancelled"], ["ready", "blocked"],
    ["pending_stripe", "succeeded"], ["pending_stripe", "failed"],
  ];
  for (const [from, to] of ALLOWED) {
    it(`control: ${from} -> ${to} is allowed`, async () => {
      const s = await scenario(from === "ready" ? "ready" : "pending_stripe");
      await setStatus(s.attemptId, to);
      expect(await statusOf(s.attemptId)).toBe(to);
    });
  }

  it("a failed attempt cannot come back to ready or pending_stripe, so it can never be claimed and sent again", async () => {
    const s = await scenario("failed");
    await refused(setStatus(s.attemptId, "ready"), /status cannot move from failed to ready/);
    await refused(setStatus(s.attemptId, "pending_stripe"), /status cannot move from failed to pending_stripe/);
    expect(await statusOf(s.attemptId)).toBe("failed");
  });

  it("a cancelled attempt cannot come back to ready", async () => {
    const s = await scenario("ready");
    await setStatus(s.attemptId, "cancelled");
    await refused(setStatus(s.attemptId, "ready"), /status cannot move from cancelled to ready/);
    expect(await statusOf(s.attemptId)).toBe("cancelled");
  });

  it("a succeeded attempt cannot be rewritten failed or cancelled (the money was taken)", async () => {
    const s = await scenario("succeeded");
    await refused(setStatus(s.attemptId, "failed"), /status cannot move from succeeded to failed/);
    await refused(setStatus(s.attemptId, "cancelled"), /status cannot move from succeeded to cancelled/);
    expect(await statusOf(s.attemptId)).toBe("succeeded");
  });

  it("a pending attempt cannot go back to ready or be cancelled while Stripe may hold it", async () => {
    const s = await scenario("pending_stripe");
    await refused(setStatus(s.attemptId, "ready"), /status cannot move from pending_stripe to ready/);
    await refused(setStatus(s.attemptId, "cancelled"), /status cannot move from pending_stripe to cancelled/);
    expect(await statusOf(s.attemptId)).toBe("pending_stripe");
  });

  it("control: a terminal row still takes non-status writes (refund bookkeeping)", async () => {
    const s = await scenario("succeeded");
    await adminQuery(`update public.payment_charge_attempts set refund_status = 'pending_stripe', refund_amount_cents = amount_cents where id = $1`, [s.attemptId]);
    expect((await q(`select refund_status from public.payment_charge_attempts where id = $1`, [s.attemptId]))[0].refund_status).toBe("pending_stripe");
  });
});

describe("0438 Stripe success on a row Hone marked failed: no writer moves failed to succeeded", () => {
  const settle = async (id: string) => {
    const pi = `pi_test_${id.replace(/-/g, "").slice(0, 16)}`;
    await adminQuery(`update public.payment_charge_attempts set stripe_payment_intent_id = $2 where id = $1`, [id, pi]);
    const [r] = await q<{ result: string; status_before: string }>(
      `select result, status_before from public.reconcile_card_payment_succeeded($1, $2, $3)`,
      [id, pi, `ch_test_${id.replace(/-/g, "").slice(0, 16)}`],
    );
    return r;
  };
  it("the webhook settlement on a failed row reports terminal_mismatch and leaves it failed, with no error from the guard", async () => {
    const s = await scenario("failed");
    expect(await settle(s.attemptId)).toEqual({ result: "terminal_mismatch", status_before: "failed" });
    expect(await statusOf(s.attemptId)).toBe("failed");
  });
  it("control: the same settlement on a pending_stripe row moves it to succeeded", async () => {
    const s = await scenario("pending_stripe");
    expect((await settle(s.attemptId)).status_before).toBe("pending_stripe");
    expect(await statusOf(s.attemptId)).toBe("succeeded");
  });
  it("a direct failed -> succeeded update is refused as postgres (the table owner) and as service_role", async () => {
    const s = await scenario("failed");
    await refused(setStatus(s.attemptId, "succeeded"), /status cannot move from failed to succeeded/);
    await refused(
      asRole("service_role", (u) => u(`update public.payment_charge_attempts set status = 'succeeded', charged_at = now() where id = $1`, [s.attemptId])),
      /status cannot move from failed to succeeded/,
    );
    expect(await statusOf(s.attemptId)).toBe("failed");
  });
  for (const role of ["anon", "authenticated", "service_role"] as const) {
    it(`${role} cannot call the guard function itself (permission denied)`, async () => {
      await expect(asRole(role, (u) => u(`select public.payment_charge_attempts_status_transition_guard()`))).rejects.toMatchObject({ code: "42501" });
    });
  }
});

describe("0438 the guard function is not callable", () => {
  it("payment_charge_attempts_status_transition_guard: no EXECUTE for anon, authenticated or service_role", async () => {
    const [r] = await q(
      `select has_function_privilege('anon', $1, 'execute') a, has_function_privilege('authenticated', $1, 'execute') u,
              has_function_privilege('service_role', $1, 'execute') s`,
      ["public.payment_charge_attempts_status_transition_guard()"],
    );
    expect(r).toEqual({ a: false, u: false, s: false });
  });
});
