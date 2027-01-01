import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminQuery, asRole, asUser, closePool, seedMember, type SeededStudio } from "./helpers/harness";
import { cleanupPaymentScenario, seedQuickCheckoutScenario, type PaymentScenario, type SeedOptions } from "./helpers/payment-seed";
import { useTaxPilot } from "./helpers/tax-pilot";
import { buildIssuedReceiptDocument, parseIssuedReceipt } from "@/lib/billing/issued-receipt";

let restoreTaxMode: () => Promise<void>;
beforeAll(async () => { restoreTaxMode = await useTaxPilot(); });

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
type Q = (t: string, p?: unknown[]) => Promise<{ rows: Row[] }>;
type Ref = [source: "charge_attempt" | "visit_external_payment" | "settlement", id: string];
const created: string[] = [];

afterAll(async () => {
  for (const id of created) await cleanupPaymentScenario(id).catch(() => undefined);
  await restoreTaxMode();
  await closePool();
});

const owner = <T,>(s: PaymentScenario, fn: (q: Q) => Promise<T>) => asUser(s.practitionerUserId, fn as never) as Promise<T>;
const ISSUE = "select * from public.issue_payment_receipts($1,$2,$3,$4,$5)";
const PORTAL = "select * from public.issue_client_payment_receipts($1,$2,$3,$4,$5)";
const params = (studioId: string, clientId: string, refs: Ref[], live = false) => [studioId, clientId, refs.map(([source]) => source), refs.map(([, id]) => id), live];
const issue = (s: PaymentScenario, refs: Ref[], clientId = s.clientId, live = false) =>
  owner(s, (q) => q(ISSUE, params(s.studioId, clientId, refs, live))).then((r) => r.rows);
const portal = (studioId: string, clientId: string, refs: Ref[], live = false) =>
  asRole("service_role", (q) => q(PORTAL, params(studioId, clientId, refs, live))).then((r) => r.rows as Row[]);
const list = (studioId: string, clientId: string, recorded = true, live = false) =>
  asRole("service_role", (q) => q("select * from public.list_client_payment_receipts($1,$2,$3,$4)", [studioId, clientId, live, recorded])).then((r) => r.rows as Row[]);
const numbers = (s: PaymentScenario) =>
  adminQuery("select receipt_number n from public.payment_receipts where studio_id = $1 order by 1", [s.studioId]).then((r) => r.rows.map((row: Row) => row.n));

async function studio(opts: SeedOptions = {}): Promise<PaymentScenario> {
  const s = await seedQuickCheckoutScenario({ appointmentStatus: "completed", withSession: true, attempt: "none",
    bookedService: { name: "Synthetic service", priceCents: 8000 }, ...opts });
  created.push(s.studioId);
  return s;
}
async function visit(s: PaymentScenario, days: number, clientId = s.clientId): Promise<string> {
  const id = randomUUID();
  await adminQuery(
    `insert into public.appointments select (jsonb_populate_record(null::public.appointments, to_jsonb(a) || jsonb_build_object(
       'id', $2::uuid, 'client_id', $4::uuid, 'starts_at', a.starts_at - make_interval(days => $3), 'ends_at', a.ends_at - make_interval(days => $3)))).*
     from public.appointments a where a.id = $1`, [s.appointmentId, id, days, clientId]);
  return id;
}
async function settle(s: PaymentScenario, appointmentId: string, method = "paid_cash", cents = 8000): Promise<Ref> {
  const r = await owner(s, (q) => method === "waived"
    ? q("select * from public.waive_appointment_fee($1,$2,$3,null,false)", [s.studioId, appointmentId, cents])
    : q("select * from public.record_appointment_settlement($1,$2,$3,$4,null,false)", [s.studioId, appointmentId, method, cents]));
  expect(r.rows[0].result).toBe("recorded");
  const row = await adminQuery("select id from public.appointment_settlements where appointment_id = $1 and superseded_at is null", [appointmentId]);
  return ["settlement", row.rows[0].id];
}
async function pilot(s: PaymentScenario, ...keys: string[]) {
  for (const key of keys) {
    await adminQuery("update public.platform_rollouts set mode = 'pilot' where key = $1 and mode = 'off'", [key]);
    await adminQuery("insert into public.platform_rollout_studios (rollout_key, studio_id) values ($1, $2) on conflict do nothing", [key, s.studioId]);
  }
}
async function external(s: PaymentScenario, method: string, cents: number, confirm = true): Promise<Ref> {
  const r = await owner(s, (q) => q("select * from public.record_visit_external_payment($1,$2,$3,$4,$5,null)", [s.studioId, s.appointmentId, method, cents, randomUUID()]));
  expect(r.rows[0].result).toBe("recorded");
  if (confirm && r.rows[0].state !== "confirmed") await owner(s, (q) => q("select * from public.confirm_visit_external_payment($1,$2)", [s.studioId, r.rows[0].payment_id]));
  return ["visit_external_payment", r.rows[0].payment_id];
}
const raw = (sql: string) => adminQuery(`begin; set local session_replication_role = replica; ${sql}; commit;`);
const card = async (s: PaymentScenario): Promise<Ref> =>
  ["charge_attempt", (await adminQuery("select id from public.payment_charge_attempts where studio_id = $1", [s.studioId])).rows[0].id];

async function taxedStudio(): Promise<PaymentScenario> {
  const s = await studio();
  await adminQuery("update public.studios set timezone = 'America/Toronto' where id = $1", [s.studioId]);
  await adminQuery("update public.services set active = false where studio_id = $1 and id <> $2", [s.studioId, s.serviceId]);
  await pilot(s, "split_payments", "studio_taxes");
  await adminQuery("update public.appointments set starts_at = '2027-01-15T17:00:00Z', ends_at = '2027-01-15T18:00:00Z' where id = $1", [s.appointmentId]);
  await owner(s, (q) => q("select * from public.set_studio_tax_settings($1,0,'123456789RT0001','2020-01-01'::date)", [s.studioId]));
  await adminQuery("select * from public.record_studio_tax_rules($1,1,'visit_date',true,true,'Synthetic accountant','2026-12-01'::date,'REF-1',$2,'support@example.test')", [s.studioId, randomUUID()]);
  const tax = await owner(s, (q) => q("select * from public.create_studio_tax($1,'HST',13000,'2027-01-01'::date,true)", [s.studioId]));
  const chose = await owner(s, (q) => q("select * from public.set_studio_tax_service_choice($1,$2,'named_tax',$3,'exclusive')", [s.studioId, s.serviceId, tax.rows[0].studio_tax_id]));
  const on = await owner(s, (q) => q("select * from public.set_studio_tax_collection($1,2,true)", [s.studioId]));
  expect([tax.rows[0].result, chose.rows[0].result, on.rows[0].result]).toEqual(["created", "saved", "on"]);
  return s;
}

describe("0748 numbers: one for each payment, in order, no gap", () => {
  it("numbers card, cash and waiver 1, 2, 3 by payment date, repeats the same answer, and starts again in another studio", async () => {
    const s = await studio({ attempt: "succeeded" });
    const refs = [await settle(s, await visit(s, 14), "waived"), await settle(s, await visit(s, 7)), await card(s)];
    for (const days of [21, 28, 35, 42]) refs.push(await settle(s, await visit(s, days)));
    await adminQuery("update public.payment_charge_attempts set charged_at = now() - interval '1 day' where id = $1", [refs[2][1]]);
    const first = await issue(s, refs);
    const byId = new Map(first.map((r) => [r.payment_id, r.receipt_number]));
    expect(refs.map(([, id]) => byId.get(id))).toEqual([2, 3, 1, 4, 5, 6, 7]);
    expect(await issue(s, [...refs, refs[0]])).toEqual(first);
    const other = await studio();
    expect((await issue(other, [await settle(other, other.appointmentId)]))[0].receipt_number).toBe(1);
  });

  it("many requests at once give each payment one number and leave no gap", async () => {
    const s = await studio();
    const refs = [await settle(s, s.appointmentId)];
    for (const days of [7, 14, 21, 28]) refs.push(await settle(s, await visit(s, days)));
    const answers = await Promise.all([
      issue(s, refs), issue(s, [...refs].reverse()), issue(s, refs.slice(0, 2)), issue(s, refs.slice(2)),
      portal(s.studioId, s.clientId, refs), portal(s.studioId, s.clientId, [refs[4]]),
    ]);
    const seen = new Map<string, Set<number>>();
    for (const r of answers.flat()) seen.set(r.payment_id, (seen.get(r.payment_id) ?? new Set()).add(r.receipt_number));
    expect([...seen.values()].map((set) => set.size)).toEqual([1, 1, 1, 1, 1]);
    expect(await numbers(s)).toEqual([1, 2, 3, 4, 5]);
  });

  it("a request that starts while another is numbering waits for it and takes the next number", async () => {
    const s = await studio();
    const [a, b] = [await settle(s, s.appointmentId), await settle(s, await visit(s, 7))];
    let second: Promise<Row[]> | undefined;
    await owner(s, async (q) => {
      expect((await q(ISSUE, params(s.studioId, s.clientId, [a]))).rows[0].receipt_number).toBe(1);
      const me = (await q("select pg_backend_pid() pid")).rows[0].pid;
      second = issue(s, [b]);
      second.catch(() => undefined);
      await expect.poll(async () => (await adminQuery("select count(*)::int n from pg_stat_activity where $1 = any(pg_blocking_pids(pid))", [me])).rows[0].n, { timeout: 10_000 }).toBe(1);
    });
    expect((await second!)[0].receipt_number).toBe(2);
  });

  it("a request that fails after taking a number gives it back", async () => {
    const s = await studio();
    const [a, b] = [await settle(s, s.appointmentId), await settle(s, await visit(s, 7))];
    await expect(owner(s, async (q) => { await q(ISSUE, params(s.studioId, s.clientId, [a])); throw new Error("stopped"); })).rejects.toThrow("stopped");
    expect(await numbers(s)).toEqual([]);
    expect((await issue(s, [b]))[0].receipt_number).toBe(1);
  });

  it("gives nothing to a balance owed, a pending or failed payment, the other Stripe mode or an unknown id", async () => {
    const s = await studio();
    await pilot(s, "split_payments");
    const owes = await settle(s, await visit(s, 7), "still_owes");
    await owner(s, (q) => q("select * from public.ensure_visit_bill($1,$2,null,null,false)", [s.studioId, s.appointmentId]));
    const pending = await external(s, "paid_e_transfer", 1000, false);
    expect((await adminQuery("select state from public.visit_external_payments where id = $1", [pending[1]])).rows[0].state).toBe("pending_confirmation");
    expect(await issue(s, [owes, ["settlement", randomUUID()], pending])).toEqual([]);
    for (const attempt of ["ready", "pending_stripe", "failed"] as const) {
      const c = await studio({ attempt });
      expect(await issue(c, [await card(c)]), attempt).toEqual([]);
      expect(await numbers(c)).toEqual([]);
    }
    const failed = await studio({ attempt: "succeeded" });
    await raw(`update public.payment_charge_attempts set status = 'failed' where studio_id = '${failed.studioId}'`);
    expect((await adminQuery("select status, charged_at is not null as timed from public.payment_charge_attempts where studio_id = $1", [failed.studioId])).rows[0]).toEqual({ status: "failed", timed: true });
    expect(await issue(failed, [await card(failed)])).toEqual([]);
    const paid = await studio({ attempt: "succeeded" });
    expect(await issue(paid, [await card(paid)], paid.clientId, true)).toEqual([]);
    expect(await numbers(s)).toEqual([]);
    expect(await numbers(paid)).toEqual([]);
    expect(await issue(paid, [await card(paid)])).toHaveLength(1);
    expect(await issue(paid, [await card(paid)], paid.clientId, true)).toEqual([]);
  });
});

describe("0748 the receipt is frozen", () => {
  it("keeps money, tax, names and business details through every later edit, and cannot be changed or deleted", async () => {
    const s = await taxedStudio();
    await adminQuery("insert into public.client_legal_identities (client_id, studio_id, legal_given_name, legal_family_name) values ($1,$2,'Synthetic','Legal')", [s.clientId, s.studioId]);
    const ref = await settle(s, s.appointmentId, "paid_cash", 9040);
    const [first] = await issue(s, [ref]);
    expect(first.snapshot).toMatchObject({
      v: "1", method: "paid_cash", currency: "cad", amount_cents: 9040, subtotal_cents: 8000, tax_cents: 1040, tax_registration: "123456789RT0001",
      tax_lines: [{ label: "HST", rate_milli_pct: 13000, tax_cents: 1040 }], service_name: "Synthetic service", client_legal_name: "Synthetic Legal", card: null,
    });
    expect(Object.keys(first.snapshot.studio).sort()).toEqual(["address", "name", "owner_email", "postcare_contact_email", "timezone"]);
    expect(first.snapshot.recorded_at).toBe(first.snapshot.paid_at);
    await adminQuery("update public.studios set name = 'Renamed', address = 'Moved' where id = $1", [s.studioId]);
    await adminQuery("update public.services set name = 'Renamed', price_cents = 1 where studio_id = $1", [s.studioId]);
    await adminQuery("update public.clients set name = 'Renamed' where id = $1", [s.clientId]);
    await adminQuery("update public.client_legal_identities set legal_family_name = 'Changed' where client_id = $1", [s.clientId]);
    await owner(s, (q) => q("select * from public.set_studio_tax_settings($1,(select max(version) from public.studio_tax_settings where studio_id = $1),'999999999RT0001','2020-01-01'::date)", [s.studioId]));
    expect(await issue(s, [ref])).toEqual([first]);
    const [mine] = await portal(s.studioId, s.clientId, [ref]);
    expect(mine.receipt_number).toBe(first.receipt_number);
    expect(mine.snapshot).not.toHaveProperty("client_legal_name");
    for (const sql of ["update public.payment_receipts set receipt_number = 99 where payment_id = $1", "delete from public.payment_receipts where payment_id = $1"]) {
      await expect(adminQuery(sql, [ref[1]])).rejects.toMatchObject({ code: "23514" });
    }
  });

  it("uses Toronto time for a studio without a time zone", async () => {
    const s = await studio();
    await raw(`update public.studios set timezone = null where id = '${s.studioId}'`);
    expect((await issue(s, [await settle(s, s.appointmentId)]))[0].snapshot.studio.timezone).toBe("America/Toronto");
  });

  it("drops tax lines that do not add up to the tax, and keeps the total", async () => {
    const s = await taxedStudio();
    const ref = await settle(s, s.appointmentId, "paid_cash", 9040);
    await raw(`update public.sale_tax_lines set tax_cents = tax_cents - 1 where sale_id = '${ref[1]}'`);
    expect((await issue(s, [ref]))[0].snapshot).toMatchObject({ tax_cents: 1040, tax_lines: [] });
  });

  it("split cash and e-transfer carry the visit's own total and tax, and only a refund can follow a confirmed payment", async () => {
    const s = await taxedStudio();
    await owner(s, (q) => q("select * from public.ensure_visit_bill($1,$2,null,null,false)", [s.studioId, s.appointmentId]));
    const cash = await external(s, "paid_cash", 5000);
    const transfer = await external(s, "paid_e_transfer", 4040);
    const before = await issue(s, [cash, transfer]);
    const cashReceipt = before.find((r) => r.payment_id === cash[1])!;
    expect(cashReceipt.snapshot).toMatchObject({ amount_cents: 5000, visit_total_cents: 9040, subtotal_cents: 8000, tax_cents: 1040, tax_lines: [{ tax_cents: 1040 }] });
    expect(cashReceipt.live).toMatchObject({ state: "current", refunds: [], charge: null });
    const refund = (cents: number) => owner(s, (q) => q("select * from public.request_payment_refund($1,$2,null,$3,$5,'payment_reversal','Synthetic refund',$4)", [s.studioId, s.appointmentId, cash[1], randomUUID(), cents]));
    const refunded = await refund(1000);
    expect((await refund(500)).rows[0].result).toBe("requested");
    const voided = await owner(s, (q) => q("select * from public.void_visit_external_payment($1,$2,'Synthetic void')", [s.studioId, transfer[1]]));
    expect([refunded.rows[0].result, voided.rows[0].result]).toEqual(["requested", "confirmed_is_final"]);
    const after = await issue(s, [cash, transfer]);
    const live = new Map(after.map((r) => [r.payment_id, r.live]));
    expect(live.get(cash[1]).refunds.map((r: Row) => [r.amount_cents, r.status, r.currency]).sort()).toEqual([[1000, "succeeded", "cad"], [500, "succeeded", "cad"]]);
    const shown = buildIssuedReceiptDocument(parseIssuedReceipt(after.find((r) => r.payment_id === cash[1]))!)!;
    expect(shown.detailRows).toContainEqual({ label: "Amount retained", value: "$35.00 CAD", monospace: false });
    expect(live.get(transfer[1])).toMatchObject({ state: "current", refunds: [] });
    expect(after.map((r) => [r.receipt_number, r.snapshot])).toEqual(before.map((r) => [r.receipt_number, r.snapshot]));
    expect((await list(s.studioId, s.clientId)).map((r) => r.payment_id).sort()).toEqual([cash[1], transfer[1]].sort());
  });

  it("a waiver keeps the fee it forgave and carries no tax; a payment that was corrected before it had a receipt gets none", async () => {
    const s = await studio();
    const part = await settle(s, s.appointmentId, "waived", 5000);
    expect((await issue(s, [part]))[0].snapshot).toMatchObject({ method: "waived", amount_cents: 5000, fee_cents: 8000, subtotal_cents: null, tax_cents: null, tax_lines: [] });
    const adjustedVisit = await visit(s, 7);
    const adjusted = await owner(s, (q) => q(
      `select * from public.record_adjusted_appointment_settlement(p_studio_id => $1, p_appointment_id => $2, p_method => 'waived', p_amount_cents => 8000,
         p_note => null, p_livemode => false, p_reference_fee_cents => 8000, p_final_fee_cents => 0, p_fee_adjustment_reason => 'Synthetic reason')`, [s.studioId, adjustedVisit]));
    expect((await issue(s, [["settlement", adjusted.rows[0].settlement_id]]))[0].snapshot).toMatchObject({ amount_cents: 8000, fee_cents: 8000 });
    const taxed = await taxedStudio();
    const ref = await settle(taxed, taxed.appointmentId, "paid_cash", 9040);
    await raw(`update public.appointment_settlements set method = 'waived' where id = '${ref[1]}'`);
    expect((await issue(taxed, [ref]))[0].snapshot).toMatchObject({ method: "waived", subtotal_cents: null, tax_cents: null, tax_lines: [], tax_registration: null });
    const wrong = await settle(s, await visit(s, 14));
    await correct(s, wrong);
    expect(await issue(s, [wrong])).toEqual([]);
  });

  it("a correction during the first issue never leaves the old payment looking current, and neither request waits for the other", async () => {
    const s = await studio();
    const ref = await settle(s, s.appointmentId);
    await owner(s, async (q) => {
      await q(CORRECT, [s.studioId, ref[1]]);
      expect((await issue(s, [ref]))[0].live.state).toBe("current");
    });
    const [after] = await issue(s, [ref]);
    expect(after).toMatchObject({ receipt_number: 1, live: { state: "corrected" } });
  });

  it("an undo that leaves no replacement reads as undone", async () => {
    const s = await studio();
    const ref = await settle(s, s.appointmentId);
    await issue(s, [ref]);
    const state = async () => (await issue(s, [ref]))[0].live.state;
    expect(await state()).toBe("current");
    await adminQuery(`begin; set local session_replication_role = replica;
      alter table public.appointment_settlements drop constraint if exists appointment_settlements_superseded_evidence_check;
      update public.appointment_settlements set superseded_at = now() where id = '${ref[1]}';
      do $$ begin
        if public.payment_receipt_live('${s.studioId}', 'settlement', '${ref[1]}') ->> 'state' is distinct from 'undone' then raise exception 'not undone'; end if;
      end $$;
      rollback;`);
    expect(await state()).toBe("current");
  });
});

const CORRECT = "select * from public.supersede_appointment_settlement($1,$2,'paid_e_transfer',8000,'Synthetic correction',null,false)";
const correct = async (s: PaymentScenario, ref: Ref) => {
  expect((await owner(s, (q) => q(CORRECT, [s.studioId, ref[1]]))).rows[0].result).toBe("corrected");
};

// Constraint: must stay word for word the statement given in the PR text for an approved erasure.
const ERASE = `update public.payment_receipts
   set snapshot = snapshot || '{"client_name": null, "client_preferred_name": null, "client_legal_name": null}'
     || case when jsonb_typeof(snapshot -> 'card') = 'object'
          then jsonb_build_object('card', (snapshot -> 'card') || '{"last4": null}') else '{}' end
 where studio_id = $1 and snapshot ->> 'client_id' = $2`;

describe("0748 erasing a client's name by hand", () => {
  it("removes the names and card digits, keeps everything else, and the receipt still opens", async () => {
    const s = await studio({ attempt: "succeeded" });
    await adminQuery("insert into public.client_legal_identities (client_id, studio_id, legal_given_name, legal_family_name) values ($1,$2,'Synthetic','Legal')", [s.clientId, s.studioId]);
    await adminQuery("update public.clients set preferred_name = 'Synthetic preferred' where id = $1", [s.clientId]);
    const refs = [await card(s), await settle(s, await visit(s, 7)), await settle(s, await visit(s, 14), "waived")];
    const before = await issue(s, refs);
    const [stranger] = (await adminQuery("insert into public.clients (studio_id, name) values ($1, 'Synthetic other client') returning id", [s.studioId])).rows;
    const theirs = await settle(s, await visit(s, 21, stranger.id));
    const kept = await issue(s, [theirs], stranger.id);

    for (const role of ["anon", "authenticated", "service_role"] as const) await expect(asRole(role, (q) => q(ERASE, [s.studioId, s.clientId])), role).rejects.toMatchObject({ code: "42501" });
    await expect(owner(s, (q) => q(ERASE, [s.studioId, s.clientId]))).rejects.toMatchObject({ code: "42501" });
    expect(await issue(s, refs)).toEqual(before);

    for (let run = 0; run < 2; run += 1) expect((await adminQuery(ERASE, [s.studioId, s.clientId])).rowCount).toBe(3);
    const after = await issue(s, refs);
    const names = { client_name: null, client_preferred_name: null, client_legal_name: null };
    expect(after).toEqual(before.map((r) => ({ ...r, snapshot: { ...r.snapshot, ...names, card: r.snapshot.card && { ...r.snapshot.card, last4: null } } })));
    expect(await issue(s, [theirs], stranger.id)).toEqual(kept);
    for (const row of [...after, ...(await portal(s.studioId, s.clientId, refs))]) {
      const shown = JSON.stringify(buildIssuedReceiptDocument(parseIssuedReceipt(row)!));
      expect(shown).toContain("Name removed");
      expect(shown).not.toMatch(/Synthetic (Legal|preferred)|4242/);
    }
  });

  it("refuses every other change, before and after an erasure", async () => {
    const s = await studio({ attempt: "succeeded" });
    const ref = await card(s);
    await issue(s, [ref]);
    const change = (set: string) => adminQuery(`update public.payment_receipts set ${set} where studio_id = $1 and payment_id = $2`, [s.studioId, ref[1]]);
    const erased = ERASE.slice(ERASE.indexOf("snapshot || "), ERASE.indexOf(" where "));
    const refused = [
      `snapshot = snapshot || '{"client_name": "Another name"}'`, `snapshot = snapshot || '{"client_name": null}'`, `snapshot = snapshot - 'client_name'`,
      `snapshot = ${erased} || '{"amount_cents": 1}'`, `snapshot = ${erased} || '{"client_id": null}'`, `snapshot = ${erased} || '{"extra": 1}'`,
      `snapshot = ${erased}, receipt_number = 99`, `snapshot = ${erased}, issued_at = now()`, `snapshot = ${erased}, payment_id = gen_random_uuid()`,
    ];
    for (const set of refused) await expect(change(set), set).rejects.toMatchObject({ code: "23514" });
    await adminQuery(ERASE, [s.studioId, s.clientId]);
    for (const set of [...refused.filter((value) => !value.includes('{"client_name": null}')), `snapshot = jsonb_set(snapshot, '{card,last4}', '"4242"')`]) {
      await expect(change(set), set).rejects.toMatchObject({ code: "23514" });
    }
    await expect(adminQuery("delete from public.payment_receipts where studio_id = $1", [s.studioId])).rejects.toMatchObject({ code: "23514" });
  });
});

describe("0748 card receipts", () => {
  it("freezes the card and its client even without a visit, and reads refunds and an open review live", async () => {
    const s = await studio({ attempt: "succeeded" });
    const ref = await card(s);
    await adminQuery("update public.payment_charge_attempts set appointment_id = null where id = $1", [ref[1]]);
    const [first] = await issue(s, [ref]);
    expect(first.snapshot).toMatchObject({ method: "card", client_id: s.clientId, appointment_starts_at: null, card: { livemode: false, last4: "4242" } });
    expect(JSON.stringify(first.snapshot)).not.toMatch(/pi_|ch_|acct_|pm_/);
    expect(first.live).toMatchObject({ state: "current", refunds: [], charge: { under_review: false, refund_status: null } });
    await adminQuery("update public.client_payment_methods set last4 = '1111' where studio_id = $1", [s.studioId]);
    await adminQuery(
      `insert into public.payment_refunds (studio_id, attempt_id, amount_cents, currency, kind, reason, status, submission_id)
       select studio_id, id, 500, currency, 'payment_reversal', 'Synthetic refund', 'pending_stripe', $2 from public.payment_charge_attempts where id = $1`, [ref[1], randomUUID()]);
    const [after] = await portal(s.studioId, s.clientId, [ref]);
    expect(after.snapshot.card.last4).toBe("4242");
    expect(after.live.refunds).toEqual([expect.objectContaining({ amount_cents: 500, status: "pending_stripe" })]);
  });

  it("is under review while a refund review is open, not after it is resolved, and leaves older refunds to the charge", async () => {
    const s = await studio({ attempt: "succeeded" });
    const ref = await card(s);
    const review = async () => (await issue(s, [ref]))[0].live.charge.under_review;
    expect(await review()).toBe(false);
    const hex = randomUUID().replaceAll("-", "");
    await adminQuery(
      `insert into public.payment_refund_reviews (studio_id, attempt_id, appointment_id, stripe_refund_id, stripe_refund_status, amount_cents, currency, stripe_event_id, stripe_event_created, reason_code)
       select studio_id, id, appointment_id, 're_' || $2, 'succeeded', 500, currency, 'evt_' || $2, 1, 'partial_dashboard_refund' from public.payment_charge_attempts where id = $1`, [ref[1], hex]);
    expect(await review()).toBe(true);
    await raw(`update public.payment_refund_reviews set resolved_at = now(), closed_code = 'auto_recorded' where stripe_refund_id = 're_${hex}'`);
    expect(await review()).toBe(false);
    await raw(`insert into public.payment_refunds (studio_id, attempt_id, amount_cents, currency, kind, reason, status, submission_id, legacy)
       select studio_id, id, 500, currency, 'payment_reversal', 'Synthetic refund', 'pending_stripe', gen_random_uuid(), true from public.payment_charge_attempts where id = '${ref[1]}'`);
    expect((await issue(s, [ref]))[0].live.refunds).toEqual([]);
  });
});

describe("0748 who can see a receipt", () => {
  it("another client, another studio and an archived client get nothing, and no number is used", async () => {
    const s = await studio();
    const other = await studio();
    const ref = await settle(s, s.appointmentId);
    const [stranger] = (await adminQuery("insert into public.clients (studio_id, name) values ($1, 'Synthetic other client') returning id", [s.studioId])).rows;
    const nobody = async () => {
      expect(await portal(s.studioId, stranger.id, [ref])).toEqual([]);
      expect(await portal(other.studioId, s.clientId, [ref])).toEqual([]);
      expect(await portal(other.studioId, other.clientId, [ref])).toEqual([]);
      expect(await issue(s, [ref], stranger.id)).toEqual([]);
      expect(await issue(other, [ref])).toEqual([]);
      expect(await list(s.studioId, stranger.id)).toEqual([]);
      expect(await list(other.studioId, s.clientId)).toEqual([]);
    };
    await nobody();
    expect(await numbers(s)).toEqual([]);
    await issue(s, [ref]);
    await nobody();
    await expect(owner(other, (q) => q(ISSUE, params(s.studioId, s.clientId, [ref])))).rejects.toMatchObject({ code: expect.stringMatching(/^(42501|23514)$/) });
    await adminQuery("update public.clients set archived_at = now() where id = $1", [s.clientId]);
    expect(await portal(s.studioId, s.clientId, [ref])).toEqual([]);
    expect(await list(s.studioId, s.clientId)).toEqual([]);
    expect(await issue(s, [ref])).toHaveLength(1);
  });

  it("the portal list holds the client's paid and waived payments, and only cards when recorded receipts are off", async () => {
    const s = await studio({ attempt: "succeeded" });
    const cash = await settle(s, await visit(s, 7));
    const waiver = await settle(s, await visit(s, 14), "waived");
    await settle(s, await visit(s, 21), "still_owes");
    const ids = async (...args: [boolean?, boolean?]) => (await list(s.studioId, s.clientId, ...args)).map((r) => r.payment_id).sort();
    const cardId = (await card(s))[1];
    expect(await ids()).toEqual([cash[1], waiver[1], cardId].sort());
    expect(await ids(false)).toEqual([cardId]);
    expect(await ids(false, true)).toEqual([]);
    await correct(s, cash);
    const replacement = (await adminQuery("select superseded_by_settlement_id id from public.appointment_settlements where id = $1", [cash[1]])).rows[0].id;
    expect(await ids()).toEqual([replacement, waiver[1], cardId].sort());
  });

  it("only the owner issues for a studio, only the server issues for the portal, and nobody reads the table or a helper", async () => {
    const s = await studio();
    const ref = await settle(s, s.appointmentId);
    const member = await seedMember({ studioId: s.studioId } as SeededStudio, "receipts");
    await expect(asUser(member.userId, (q) => q(ISSUE, params(s.studioId, s.clientId, [ref])))).rejects.toMatchObject({ code: "42501" });
    await issue(s, [ref]);
    const denied: Array<[string, unknown[], ReadonlyArray<"anon" | "authenticated" | "service_role">]> = [
      [ISSUE, params(s.studioId, s.clientId, [ref]), ["anon", "service_role"]],
      [PORTAL, params(s.studioId, s.clientId, [ref]), ["anon", "authenticated"]],
      ["select * from public.list_client_payment_receipts($1,$2,false,true)", [s.studioId, s.clientId], ["anon", "authenticated"]],
      ["select * from public.payment_receipts_issue_core($1,$2,$3,$4,$5)", params(s.studioId, s.clientId, [ref]), ["anon", "authenticated", "service_role"]],
      ["select public.payment_receipt_snapshot($1,'settlement',$2)", [s.studioId, ref[1]], ["anon", "authenticated", "service_role"]],
      ["select public.payment_receipt_live($1,'settlement',$2)", [s.studioId, ref[1]], ["anon", "authenticated", "service_role"]],
      ["select * from public.payment_receipts", [], ["anon", "authenticated", "service_role"]],
    ];
    for (const [sql, args, roles] of denied) for (const role of roles) await expect(asRole(role, (q) => q(sql, args)), `${role} ${sql}`).rejects.toMatchObject({ code: "42501" });
    await expect(owner(s, (q) => q("select * from public.payment_receipts"))).rejects.toMatchObject({ code: "42501" });
  });

  it("erasing a studio erases its receipts", async () => {
    const s = await studio();
    await issue(s, [await settle(s, s.appointmentId)]);
    await cleanupPaymentScenario(s.studioId);
    expect(await numbers(s)).toEqual([]);
  });

  it("refuses an empty, oversized or uneven request", async () => {
    const s = await studio();
    const ids = Array.from({ length: 501 }, () => randomUUID());
    for (const [sources, payments] of [[[], []], [["settlement"], []], [ids.map(() => "settlement"), ids]]) {
      await expect(owner(s, (q) => q(ISSUE, [s.studioId, s.clientId, sources, payments, false]))).rejects.toMatchObject({ code: "22023" });
    }
  });
});
