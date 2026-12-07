import { afterAll, describe, expect, it } from "vitest";
import { adminQuery, closePool } from "./helpers/harness";
import { cleanupPaymentScenario, seedQuickCheckoutScenario, type PaymentScenario } from "./helpers/payment-seed";

// 0440 (HON-168): launch readiness B5. Each test drives the write the guard must refuse and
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

describe("0440 a consent signature never changes once written", () => {
  it("even the service role cannot rewrite the signed name, response or signing time", async () => {
    const s = await scenario("ready");
    const [sig] = await q(`select id, signature_name, response, signed_at from public.client_consent_signatures where studio_id = $1 limit 1`, [s.studioId]);
    await refused(adminQuery(`update public.client_consent_signatures set signature_name = 'Someone Else' where id = $1`, [sig.id]), /cannot be changed once written/);
    await refused(adminQuery(`update public.client_consent_signatures set response = 'denied' where id = $1`, [sig.id]), /cannot be changed once written/);
    await refused(adminQuery(`update public.client_consent_signatures set signed_at = now() - interval '1 year' where id = $1`, [sig.id]), /cannot be changed once written/);
    expect((await q(`select signature_name, response, signed_at from public.client_consent_signatures where id = $1`, [sig.id]))[0])
      .toEqual({ signature_name: sig.signature_name, response: sig.response, signed_at: sig.signed_at });
  });

  it("control: a signature can still be deleted (client and studio deletes cascade to it)", async () => {
    const s = await scenario("ready");
    await adminQuery(`delete from public.payment_charge_attempts where studio_id = $1`, [s.studioId]);
    await adminQuery(`delete from public.client_payment_methods where studio_id = $1`, [s.studioId]);
    await adminQuery(`delete from public.client_consent_signatures where studio_id = $1 and client_id = $2`, [s.studioId, s.clientId]);
    expect(await q(`select 1 from public.client_consent_signatures where studio_id = $1`, [s.studioId])).toHaveLength(0);
  });
});

describe("0440 the guard function is not callable", () => {
  it("client_consent_signatures_immutable: no EXECUTE for anon, authenticated or service_role", async () => {
    const [r] = await q(
      `select has_function_privilege('anon', $1, 'execute') a, has_function_privilege('authenticated', $1, 'execute') u,
              has_function_privilege('service_role', $1, 'execute') s`,
      ["public.client_consent_signatures_immutable()"],
    );
    expect(r).toEqual({ a: false, u: false, s: false });
  });
});
