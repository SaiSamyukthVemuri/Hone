import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { parseReceiptSnapshot } from "@/lib/billing/receipt-snapshot";
import { adminQuery, asRole, asUser, closePool } from "./helpers/harness";
import { cleanupPaymentScenario, seedQuickCheckoutScenario, type PaymentScenario } from "./helpers/payment-seed";
import { useTaxPilot } from "./helpers/tax-pilot";

// X2 (Codex P2 on receipt-snapshot.ts:85): a 0461 price reduction supersedes a taxed visit bill with a replacement
// that has scalar tax and no sale_tax_lines. A payment on the replacement bill still gets a frozen receipt with the
// revised bill's figures, and the receipt issued before the reduction keeps the original figures. Synthetic data only.

const ACTOR = randomUUID();
const REG = "123456789RT0001";
const created: string[] = [];
type Visit = PaymentScenario & { serviceId: string };
// Rows from pg are untyped; the assertions below pin their shape.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
type Q = (t: string, p?: unknown[]) => Promise<{ rows: Row[] }>;

let restoreTaxMode: () => Promise<void>;
beforeAll(async () => { restoreTaxMode = await useTaxPilot(); });
afterAll(async () => {
  for (const id of created) await cleanupPaymentScenario(id).catch(() => undefined);
  await adminQuery(`delete from public.platform_rollout_studios where rollout_key in ('split_payments', 'studio_taxes') and studio_id = any($1::uuid[])`, [created])
    .catch(() => undefined);
  await restoreTaxMode();
  await closePool();
});

const asOwner = <T,>(s: Visit, fn: (q: Q) => Promise<T>) => asUser(s.practitionerUserId, fn as never) as Promise<T>;

async function taxedVisit(): Promise<Visit> {
  const s = (await seedQuickCheckoutScenario({
    appointmentStatus: "completed", withSession: true, attempt: "none", bookedService: { name: "Synthetic service", priceCents: 8000 },
  })) as Visit;
  created.push(s.studioId);
  await adminQuery(`update public.studios set timezone = 'America/Toronto' where id = $1`, [s.studioId]);
  await adminQuery(`update public.services set active = false where studio_id = $1 and id <> $2`, [s.studioId, s.serviceId]);
  for (const key of ["split_payments", "studio_taxes"]) {
    await adminQuery(`update public.platform_rollouts set mode = 'pilot' where key = $1 and mode = 'off'`, [key]);
    await adminQuery(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ($1, $2) on conflict do nothing`, [key, s.studioId]);
  }
  await adminQuery(`update public.appointments set starts_at = '2027-01-15T17:00:00Z', ends_at = '2027-01-15T18:00:00Z' where id = $1`, [s.appointmentId]);
  await asOwner(s, (q) => q(`select * from public.set_studio_tax_settings($1,0,$2,'2020-01-01'::date)`, [s.studioId, REG]));
  await adminQuery(`select * from public.record_studio_tax_rules($1,1,'visit_date',true,true,'Synthetic accountant','2026-12-01'::date,'REF-1',$2,$3)`,
    [s.studioId, ACTOR, "support@example.test"]);
  const tax = await asOwner(s, (q) => q(`select * from public.create_studio_tax($1,'HST',10000,'2027-01-01'::date,true)`, [s.studioId]))
    .then((r) => r.rows[0].studio_tax_id as string);
  await asOwner(s, (q) => q(`select * from public.set_studio_tax_service_choice($1,$2,'named_tax',$3,'exclusive')`, [s.studioId, s.serviceId, tax]));
  await asOwner(s, (q) => q(`select * from public.set_studio_tax_collection($1,2,true)`, [s.studioId]));
  const bill = await asOwner(s, (q) => q(`select * from public.ensure_visit_bill($1,$2,null,null,false)`, [s.studioId, s.appointmentId]));
  expect(bill.rows[0].result).toBe("created");
  return s;
}

const liveBill = (s: Visit) =>
  adminQuery(`select * from public.visit_bills where studio_id = $1 and appointment_id = $2 and superseded_at is null`, [s.studioId, s.appointmentId])
    .then((r) => r.rows[0] as Row);
const payCash = (s: Visit, cents: number) =>
  asOwner(s, (q) => q(`select * from public.record_visit_external_payment($1,$2,'paid_cash',$3,$4,null)`, [s.studioId, s.appointmentId, cents, randomUUID()]))
    .then((r) => r.rows[0].payment_id as string);
const reduce = (s: Visit, external: string, cents: number) =>
  asOwner(s, (q) => q(`select * from public.request_payment_refund($1,$2,null,$3,$4,'price_reduction','synthetic reduction',$5)`,
    [s.studioId, s.appointmentId, external, cents, randomUUID()])).then((r) => r.rows[0] as Row);
const issueOwner = (s: Visit, payment: string) =>
  asOwner(s, (q) => q(`select * from public.issue_payment_receipt($1,'visit_external_payment',$2)`, [s.studioId, payment])).then((r) => r.rows[0] as Row);
const issuePortal = (s: Visit, payment: string) =>
  asRole("service_role", (q) => q(`select * from public.issue_client_payment_receipt($1,$2,'visit_external_payment',$3)`, [s.studioId, s.clientId, payment]))
    .then((r) => r.rows[0] as Row);

describe("0501 receipts on a reduced taxed visit bill (0461 supersede)", () => {
  it("a payment on the replacement bill is receipted from its scalar tax, and the earlier receipt keeps the original bill", async () => {
    const s = await taxedVisit();
    const original = await liveBill(s);
    expect({ total: original.total_cents, subtotal: original.subtotal_cents, tax: original.tax_cents }).toEqual({ total: 8800, subtotal: 8000, tax: 800 });

    const first = await payCash(s, 2000);
    const firstIssued = await issueOwner(s, first);
    expect(firstIssued.result).toBe("issued");
    expect(firstIssued.snapshot.bill).toEqual({ id: original.id, total_cents: 8800 });

    expect((await reduce(s, first, 1100)).result).toBe("requested");
    const revised = await liveBill(s);
    expect(revised.id).not.toBe(original.id);
    expect({ total: revised.total_cents, subtotal: revised.subtotal_cents, tax: revised.tax_cents }).toEqual({ total: 7700, subtotal: 7000, tax: 700 });
    const revisedLines = await adminQuery(`select count(*)::int n from public.sale_tax_lines where sale_kind = 'visit_bill' and sale_id = $1`, [revised.id]);
    expect(revisedLines.rows[0].n).toBe(0);

    const second = await payCash(s, 1000);
    const issued = await issueOwner(s, second);
    expect(issued.result).toBe("issued");
    expect(issued.snapshot).toMatchObject({ amount_paid_cents: 1000, tax_scope: "visit_bill", bill: { id: revised.id, total_cents: 7700 },
      subtotal_cents: 7000, tax_cents: 700, tax_lines: [] });
    const parsed = parseReceiptSnapshot(issued.snapshot);
    expect(parsed, "the app accepts the revised bill's scalar tax").not.toBeNull();
    expect(parsed).toMatchObject({ subtotalCents: 7000, taxCents: 700, bill: { id: revised.id, totalCents: 7700 }, taxLines: [] });

    const portal = await issuePortal(s, second);
    expect(portal).toMatchObject({ result: "existing", receipt_number: issued.receipt_number });

    const firstAgain = await issueOwner(s, first);
    expect(firstAgain.result).toBe("existing");
    expect(firstAgain.snapshot).toEqual(firstIssued.snapshot);
    expect(firstAgain.snapshot.bill).toEqual({ id: original.id, total_cents: 8800 });
    expect(firstAgain.snapshot.tax_cents).toBe(800);
  });
});
