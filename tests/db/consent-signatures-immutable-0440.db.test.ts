import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { adminQuery, asRole, asUser, closePool, seedMember, seedStudio, type SeededStudio } from "./helpers/harness";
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

describe("0440 erasure by delete still works; an edit is refused for every role", () => {
  async function signed(label: string): Promise<SeededStudio & { sigId: string }> {
    const s = await seedStudio(label);
    studios.push(s.studioId);
    const templateId = randomUUID();
    const sigId = randomUUID();
    await adminQuery(
      `insert into public.consent_form_templates (id, studio_id, title, body, form_type, version, status)
       values ($1, $2, 'Consent', 'Body', 'general', 1, 'active')`,
      [templateId, s.studioId],
    );
    await adminQuery(
      `insert into public.client_consent_signatures
         (id, studio_id, client_id, template_id, template_title_snapshot, template_body_snapshot,
          template_version, template_hash, signature_name, response)
       values ($1, $2, $3, $4, 'Consent', 'Body', 1, encode(sha256(convert_to($5, 'utf8')), 'hex'), 'Signed Client', 'accepted')`,
      [sigId, s.studioId, s.clientId, templateId, sigId],
    );
    return { ...s, sigId };
  }
  const nameOf = async (id: string) => (await q<{ signature_name: string }>(`select signature_name from public.client_consent_signatures where id = $1`, [id]))[0]?.signature_name;
  const sigCount = async (id: string) => (await q(`select 1 from public.client_consent_signatures where id = $1`, [id])).length;

  it("deleting a client (postgres, as a reviewed manual deletion would) removes that client's signatures and no other client's", async () => {
    const a = await signed("erase-client-a");
    const b = await signed("erase-client-b");
    await adminQuery(`delete from public.clients where id = $1`, [a.clientId]);
    expect(await sigCount(a.sigId)).toBe(0);
    expect(await sigCount(b.sigId)).toBe(1);
  });

  it("deleting a client as service_role removes its signatures through the cascade", async () => {
    const a = await signed("erase-client-sr");
    const removed = await asRole("service_role", async (u) => {
      await u(`delete from public.clients where id = $1`, [a.clientId]);
      return (await u(`select count(*)::int n from public.client_consent_signatures where id = $1`, [a.sigId])).rows[0].n;
    });
    expect(removed).toBe(0);
  });

  it("deleting a studio removes its signatures through the cascade", async () => {
    const a = await signed("erase-studio");
    await adminQuery(`delete from public.studios where id = $1`, [a.studioId]);
    expect(await sigCount(a.sigId)).toBe(0);
  });

  it("an edit is refused for the owner, a staff member and service_role, and the row is unchanged", async () => {
    const a = await signed("edit-refused");
    const staff = await seedMember(a, "edit-staff");
    for (const userId of [a.userId, staff.userId]) {
      const r = await asUser(userId, (u) => u(`update public.client_consent_signatures set signature_name = 'Edited' where id = $1 returning id`, [a.sigId]))
        .then((res) => res.rows.length, (err: { code?: string }) => err.code);
      expect([0, "23514", "42501"]).toContain(r);
    }
    await refused(
      asRole("service_role", (u) => u(`update public.client_consent_signatures set signature_name = 'Edited' where id = $1`, [a.sigId])),
      /cannot be changed once written/,
    );
    expect(await nameOf(a.sigId)).toBe("Signed Client");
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
