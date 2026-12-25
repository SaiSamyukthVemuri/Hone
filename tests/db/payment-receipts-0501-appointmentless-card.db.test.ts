import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { parseReceiptSnapshot } from "@/lib/billing/receipt-snapshot";
import { adminQuery, asRole, asUser, closePool } from "./helpers/harness";
import { cleanupPaymentScenario, seedQuickCheckoutScenario, type PaymentScenario } from "./helpers/payment-seed";

// Codex P2 on payment-receipt.ts:254: a card charge on a freeform session has no appointment, so the portal and email
// issue path must take the owner from the charge itself, in the same studio. Synthetic data only.

const REG = "123456789RT0001";
const created: string[] = [];
// Rows from pg are untyped; the assertions below pin their shape.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
type Q = (t: string, p?: unknown[]) => Promise<{ rows: Row[] }>;

afterAll(async () => {
  for (const id of created) await cleanupPaymentScenario(id).catch(() => undefined);
  await adminQuery(`delete from public.platform_rollout_studios where rollout_key = 'studio_taxes' and studio_id = any($1::uuid[])`, [created])
    .catch(() => undefined);
  await closePool();
});

const asOwner = <T,>(s: PaymentScenario, fn: (q: Q) => Promise<T>) => asUser(s.practitionerUserId, fn as never) as Promise<T>;

async function appointmentlessTaxedCharge(): Promise<{ s: PaymentScenario; chargeId: string }> {
  const s = await seedQuickCheckoutScenario({ label: "rcpt-noappt", appointmentStatus: "completed", withSession: false, attempt: "none" });
  created.push(s.studioId);
  await adminQuery(`update public.platform_rollouts set mode = 'pilot' where key = 'studio_taxes' and mode = 'off'`);
  await adminQuery(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ('studio_taxes', $1) on conflict do nothing`, [s.studioId]);
  await asOwner(s, (q) => q(`select * from public.set_studio_tax_settings($1,0,$2,'2020-01-01'::date)`, [s.studioId, REG]));
  const settings = await adminQuery(`select id from public.studio_tax_settings where studio_id = $1 order by version desc limit 1`, [s.studioId]);
  const sessionId = randomUUID();
  await adminQuery(
    `insert into public.sessions (id, studio_id, client_id, practitioner_id, performed_by_practitioner_id, modality, started_at)
     values ($1,$2,$3,$4,$4,'electrolysis',now())`,
    [sessionId, s.studioId, s.clientId, s.practitionerId],
  );
  const chargeId = randomUUID();
  await adminQuery(
    `insert into public.payment_charge_attempts
       (id, studio_id, charge_reason, client_id, session_id, appointment_id, created_by_practitioner_id, amount_cents, currency,
        status, stripe_livemode, stripe_payment_intent_id, stripe_charge_id, charged_at,
        tax_settings_id, tax_date, subtotal_cents, tax_cents)
     values ($1,$2,'session_payment',$3,$4,null,$5,5650,'cad','succeeded',false,$6,$7,now(),$8,'2027-01-15'::date,5000,650)`,
    [chargeId, s.studioId, s.clientId, sessionId, s.practitionerId, `pi_test_e2e_${chargeId}`, `ch_test_e2e_${chargeId}`, settings.rows[0].id],
  );
  return { s, chargeId };
}

const issuePortal = (studioId: string, clientId: string, chargeId: string) =>
  asRole("service_role", (q) => q(`select * from public.issue_client_payment_receipt($1,$2,'charge_attempt',$3)`, [studioId, clientId, chargeId]))
    .then((r) => r.rows[0] as Row);

describe("0501 receipts for a card charge with no appointment", () => {
  it("the core snapshot is built from the charge: its client, its tax and no appointment", async () => {
    const { s, chargeId } = await appointmentlessTaxedCharge();
    const issued = await asOwner(s, (q) => q(`select * from public.issue_payment_receipt($1,'charge_attempt',$2)`, [s.studioId, chargeId]))
      .then((r) => r.rows[0] as Row);
    expect(issued.result).toBe("issued");
    expect(issued.snapshot).toMatchObject({ client_id: s.clientId, appointment_id: null, subtotal_cents: 5000, tax_cents: 650, tax_registration: REG });
    const parsed = parseReceiptSnapshot(issued.snapshot);
    expect(parsed).toMatchObject({ clientId: s.clientId, subtotalCents: 5000, taxCents: 650, amountPaidCents: 5650 });
  });

  it("the service-role issue path receipts it for the charge's own client and refuses any other client", async () => {
    const { s, chargeId } = await appointmentlessTaxedCharge();
    const other = randomUUID();
    await adminQuery(`insert into public.clients (id, studio_id, name) values ($1,$2,'Synthetic other client')`, [other, s.studioId]);

    // Constraint: asRole rolls back, so every call shares one transaction to see the issued row.
    const results = await asRole("service_role", async (q) => {
      const call = (client: string) => q(`select * from public.issue_client_payment_receipt($1,$2,'charge_attempt',$3)`, [s.studioId, client, chargeId])
        .then((r) => r.rows[0] as Row);
      const before = await call(other);
      const mine = await call(s.clientId);
      const again = await call(s.clientId);
      const after = await call(other);
      const rows = await q(`select count(*)::int as n from public.payment_receipts where studio_id = $1 and payment_id = $2`, [s.studioId, chargeId]);
      return { before, mine, again, after, rows: rows.rows[0].n as number };
    });
    expect(results.before.result).toBe("not_eligible");
    expect(results.mine.result).toBe("issued");
    expect(results.mine.snapshot).toMatchObject({ client_id: s.clientId, appointment_id: null, tax_cents: 650 });
    expect(results.again).toMatchObject({ result: "existing", receipt_number: results.mine.receipt_number });
    expect(results.after.result).toBe("not_eligible");
    expect(results.rows).toBe(1);
  });

  it("the owner is looked up in the charge's own studio only", async () => {
    const { s, chargeId } = await appointmentlessTaxedCharge();
    const elsewhere = await seedQuickCheckoutScenario({ label: "rcpt-noappt-b", withSession: false, attempt: "none" });
    created.push(elsewhere.studioId);
    expect((await issuePortal(elsewhere.studioId, s.clientId, chargeId)).result).toBe("not_eligible");
    expect((await issuePortal(elsewhere.studioId, elsewhere.clientId, chargeId)).result).toBe("not_eligible");
  });
});
