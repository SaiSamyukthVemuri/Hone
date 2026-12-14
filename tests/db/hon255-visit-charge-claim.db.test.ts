import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { adminQuery, adminTx, asUser, closePool } from "./helpers/harness";
import {
  cleanupPaymentScenario,
  seedEligibleQuickCheckoutScenario,
  type PaymentScenario,
} from "./helpers/payment-seed";

// HON-255: one unbilled visit collects card money at most once, across every chart of the visit (deleted ones included),
// even when two charges are claimed at the same instant. The claim is the last step before Stripe, so this is the wall.

const created: string[] = [];
afterAll(async () => {
  for (const id of created) await cleanupPaymentScenario(id).catch(() => undefined);
  await adminQuery(
    `delete from public.platform_rollout_studios where rollout_key = 'split_payments' and studio_id = any($1::uuid[])`,
    [created],
  ).catch(() => undefined);
  await closePool();
});

async function visit(opts: { priced?: boolean } = {}): Promise<PaymentScenario & { sessionId: string }> {
  const s = await seedEligibleQuickCheckoutScenario({
    label: "hon255",
    bookedService: opts.priced ? { name: "Synthetic service", priceCents: 22500 } : undefined,
  });
  created.push(s.studioId);
  return s as PaymentScenario & { sessionId: string };
}

async function chart(s: PaymentScenario, opts: { deleted?: boolean } = {}): Promise<string> {
  const id = randomUUID();
  await adminQuery(
    `insert into public.sessions
       (id, studio_id, client_id, practitioner_id, performed_by_practitioner_id, modality, appointment_id, started_at, deleted_at)
     values ($1,$2,$3,$4,$4,'electrolysis',$5,now(),$6)`,
    [id, s.studioId, s.clientId, s.practitionerId, s.appointmentId, opts.deleted ? new Date().toISOString() : null],
  );
  return id;
}

let seq = 0;
const token = () => `${Date.now().toString(36)}${(seq++).toString(36)}${randomUUID().slice(0, 6)}`;

async function attempt(
  s: PaymentScenario,
  sessionId: string,
  opts: { status?: string; amountCents?: number; appointmentOnRow?: boolean } = {},
): Promise<string> {
  const status = opts.status ?? "ready";
  const settled = status === "succeeded";
  const r = await adminQuery(
    `insert into public.payment_charge_attempts
       (studio_id, charge_reason, client_id, session_id, appointment_id, created_by_practitioner_id, amount_cents, currency,
        status, stripe_livemode, client_payment_method_id, card_authorization_signature_id,
        stripe_payment_intent_id, stripe_charge_id, charged_at, failed_at, failure_code)
     select $1,'session_payment',$2,$3,$4,$5,$6,'cad',$7,false,
        (select id from public.client_payment_methods where client_id=$2 and studio_id=$1 limit 1),
        (select id from public.client_consent_signatures where client_id=$2 and studio_id=$1 order by template_version desc limit 1),
        $8,$9,$10,$11,$12
     returning id`,
    [
      s.studioId,
      s.clientId,
      sessionId,
      opts.appointmentOnRow === false ? null : s.appointmentId,
      s.practitionerId,
      opts.amountCents ?? 22500,
      status,
      settled ? `pi_test_${token()}` : null,
      settled ? `ch_test_${token()}` : null,
      settled ? new Date().toISOString() : null,
      status === "failed" ? new Date().toISOString() : null,
      status === "failed" ? "card_declined" : null,
    ],
  );
  return r.rows[0].id as string;
}

type Q = (text: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>;
const claimSql = `select result from public.claim_session_payment_charge_attempt($1, $2, $3)`;
const claimArgs = (s: PaymentScenario, id: string) => [id, s.practitionerId, `hone:session_payment:${id}:v1`];
async function claim(s: PaymentScenario, id: string, q: Q = adminQuery): Promise<string> {
  return (await q(claimSql, claimArgs(s, id))).rows[0].result as string;
}
const statusOf = async (id: string) =>
  (await adminQuery(`select status from public.payment_charge_attempts where id=$1`, [id])).rows[0].status as string;
const inFlight = async (s: PaymentScenario) =>
  Number(
    (
      await adminQuery(
        `select count(*) from public.payment_charge_attempts where studio_id=$1 and status in ('pending_stripe','succeeded')`,
        [s.studioId],
      )
    ).rows[0].count,
  );

describe("HON-255 one unbilled visit collects card money at most once across its charts", () => {
  it("a second chart's charge is refused once the first chart's charge is claimed", async () => {
    const s = await visit();
    const b = await chart(s);
    const first = await attempt(s, s.sessionId);
    const second = await attempt(s, b);
    expect(await claim(s, first)).toBe("claimed");
    expect(await claim(s, second)).toBe("not_ready");
    expect(await statusOf(second)).toBe("ready");
    expect(await inFlight(s)).toBe(1);
  });

  it("two charges claimed at the same instant on two charts: exactly one is claimed", async () => {
    const s = await visit();
    const b = await chart(s);
    const first = await attempt(s, s.sessionId);
    const second = await attempt(s, b);
    const results = await Promise.all([claim(s, first), claim(s, second)]);
    expect(results.filter((r) => r === "claimed")).toHaveLength(1);
    expect(await inFlight(s)).toBe(1);
  });

  it("a claim that waits on an uncommitted claim for the same visit is refused once that one commits", async () => {
    const s = await visit();
    const b = await chart(s);
    const first = await attempt(s, s.sessionId);
    const second = await attempt(s, b);
    let secondResult: string | null = null;
    let waiter: Promise<void> | null = null;
    await adminTx(async (q) => {
      expect(await claim(s, first, q)).toBe("claimed");
      waiter = claim(s, second).then((r) => {
        secondResult = r;
      });
      await new Promise((r) => setTimeout(r, 400));
      expect(secondResult).toBeNull();
    });
    await waiter;
    expect(secondResult).toBe("not_ready");
    expect(await statusOf(first)).toBe("pending_stripe");
    expect(await statusOf(second)).toBe("ready");
  });

  it("a succeeded charge on a DELETED chart blocks a charge on the replacement chart", async () => {
    const s = await visit();
    const deleted = await chart(s, { deleted: true });
    await attempt(s, deleted, { status: "succeeded" });
    const replacement = await attempt(s, s.sessionId);
    expect(await claim(s, replacement)).toBe("not_ready");
    expect(await statusOf(replacement)).toBe("ready");
  });

  it("the visit is found through the chart when the charge row carries no appointment", async () => {
    const s = await visit();
    const b = await chart(s);
    const first = await attempt(s, s.sessionId, { appointmentOnRow: false });
    const second = await attempt(s, b, { appointmentOnRow: false });
    expect(await claim(s, first)).toBe("claimed");
    expect(await claim(s, second)).toBe("not_ready");
  });

  it("a partly refunded charge still blocks a second charge", async () => {
    const s = await visit();
    const b = await chart(s);
    const paid = await attempt(s, s.sessionId, { status: "succeeded" });
    await adminQuery(
      `update public.payment_charge_attempts set refund_status='succeeded', refund_amount_cents=10000, refunded_at=now() where id=$1`,
      [paid],
    );
    expect(await claim(s, await attempt(s, b))).toBe("not_ready");
  });
});

describe("HON-255 legitimate charges still claim", () => {
  it("a re-claim of the visit's own pending charge still reconciles (already_pending)", async () => {
    const s = await visit();
    const first = await attempt(s, s.sessionId);
    expect(await claim(s, first)).toBe("claimed");
    expect(await claim(s, first)).toBe("already_pending");
  });

  it("a definite decline frees the visit: a retry on another chart claims", async () => {
    const s = await visit();
    const b = await chart(s);
    await attempt(s, s.sessionId, { status: "failed" });
    const retry = await attempt(s, b);
    expect(await claim(s, retry)).toBe("claimed");
  });

  it("a fully refunded charge frees the visit for a replacement charge", async () => {
    const s = await visit();
    const b = await chart(s);
    const paid = await attempt(s, s.sessionId, { status: "succeeded" });
    await adminQuery(
      `update public.payment_charge_attempts set refund_status='succeeded', refund_amount_cents=amount_cents, refunded_at=now() where id=$1`,
      [paid],
    );
    expect(await claim(s, await attempt(s, b))).toBe("claimed");
  });

  it("a prepared, never-sent charge on another chart does not block", async () => {
    const s = await visit();
    const b = await chart(s);
    await attempt(s, b);
    expect(await claim(s, await attempt(s, s.sessionId))).toBe("claimed");
  });

  it("a split (billed) visit claims several card payments on different charts", async () => {
    const s = await visit({ priced: true });
    await adminQuery(`update public.platform_rollouts set mode = 'pilot' where key = 'split_payments' and mode = 'off'`);
    await adminQuery(
      `insert into public.platform_rollout_studios (rollout_key, studio_id) values ('split_payments', $1) on conflict do nothing`,
      [s.studioId],
    );
    const bill = await asUser(s.practitionerUserId, (q) =>
      q(`select * from public.ensure_visit_bill($1,$2,null,null,false)`, [s.studioId, s.appointmentId]),
    );
    expect(bill.rows[0].result).toBe("created");
    const b = await chart(s);
    const first = await attempt(s, s.sessionId, { amountCents: 10000 });
    const second = await attempt(s, b, { amountCents: 5000 });
    const billed = await adminQuery(
      `select count(*) from public.payment_charge_attempts where studio_id=$1 and visit_bill_id is not null`,
      [s.studioId],
    );
    expect(Number(billed.rows[0].count)).toBe(2);
    expect(await claim(s, first)).toBe("claimed");
    expect(await claim(s, second)).toBe("claimed");
  });

  it("a charge on another visit of the same client is unaffected", async () => {
    const s = await visit();
    const other = await visit();
    expect(await claim(s, await attempt(s, s.sessionId))).toBe("claimed");
    expect(await claim(other, await attempt(other, other.sessionId))).toBe("claimed");
  });
});

describe("HON-255 privileges", () => {
  it("the claim is service_role only and the helper is granted to nobody", async () => {
    const r = await adminQuery(
      `select role,
              has_function_privilege(role, 'public.claim_session_payment_charge_attempt(uuid,uuid,text)', 'execute') as claim,
              has_function_privilege(role, 'public.visit_card_money_elsewhere(uuid,uuid,uuid,boolean)', 'execute') as helper
         from unnest(array['anon','authenticated','service_role']) as role`,
    );
    expect(r.rows).toEqual([
      { role: "anon", claim: false, helper: false },
      { role: "authenticated", claim: false, helper: false },
      { role: "service_role", claim: true, helper: false },
    ]);
  });
});

describe("HON-255 a split (billed) visit cannot collect past its balance from two charts at once", () => {
  async function billedVisit() {
    const s = await visit({ priced: true });
    await adminQuery(`update public.platform_rollouts set mode = 'pilot' where key = 'split_payments' and mode = 'off'`);
    await adminQuery(
      `insert into public.platform_rollout_studios (rollout_key, studio_id) values ('split_payments', $1) on conflict do nothing`,
      [s.studioId],
    );
    const bill = await asUser(s.practitionerUserId, (q) =>
      q(`select * from public.ensure_visit_bill($1,$2,null,null,false)`, [s.studioId, s.appointmentId]),
    );
    expect(bill.rows[0]).toMatchObject({ result: "created", total_cents: 22500 });
    return s;
  }
  const codeOf = (p: Promise<unknown>) =>
    p.then(
      () => "inserted",
      (e: { code?: string }) => e.code ?? "error",
    );
  const billedCents = async (s: PaymentScenario) =>
    Number(
      (
        await adminQuery(
          `select coalesce(sum(amount_cents),0) as c from public.payment_charge_attempts
            where studio_id=$1 and visit_bill_id is not null and status in ('ready','pending_stripe','succeeded')`,
          [s.studioId],
        )
      ).rows[0].c,
    );

  it("two card payments started at the same instant on two charts, together over the balance: one is refused", async () => {
    const s = await billedVisit();
    const b = await chart(s);
    const results = await Promise.all([
      codeOf(attempt(s, s.sessionId, { amountCents: 15000 })),
      codeOf(attempt(s, b, { amountCents: 15000 })),
    ]);
    expect(results.sort()).toEqual(["PY002", "inserted"]);
    expect(await billedCents(s)).toBe(15000);
  });

  it("a card payment that waits on an uncommitted one for the same bill is refused once that one commits", async () => {
    const s = await billedVisit();
    const b = await chart(s);
    let second: string | null = null;
    let waiter: Promise<void> | null = null;
    await adminTx(async (q) => {
      await q(
        `insert into public.payment_charge_attempts
           (studio_id, charge_reason, client_id, session_id, appointment_id, created_by_practitioner_id, amount_cents, currency, status, stripe_livemode)
         values ($1,'session_payment',$2,$3,$4,$5,15000,'cad','ready',false)`,
        [s.studioId, s.clientId, s.sessionId, s.appointmentId, s.practitionerId],
      );
      waiter = codeOf(attempt(s, b, { amountCents: 15000 })).then((r) => {
        second = r;
      });
      await new Promise((r) => setTimeout(r, 400));
      expect(second).toBeNull();
    });
    await waiter;
    expect(second).toBe("PY002");
    expect(await billedCents(s)).toBe(15000);
  });

  it("CONTROL: two payments that fit the balance are both prepared and both claimed", async () => {
    const s = await billedVisit();
    const b = await chart(s);
    const [first, second] = await Promise.all([
      attempt(s, s.sessionId, { amountCents: 12500 }),
      attempt(s, b, { amountCents: 10000 }),
    ]);
    expect(await Promise.all([claim(s, first), claim(s, second)])).toEqual(["claimed", "claimed"]);
    expect(await billedCents(s)).toBe(22500);
  });
});
