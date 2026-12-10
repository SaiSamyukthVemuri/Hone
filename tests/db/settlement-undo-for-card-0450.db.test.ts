import { afterAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { randomUUID } from "node:crypto";
import { adminQuery, asRole, asUser, closePool, resolveLocalDbUrl, seedMember } from "./helpers/harness";
import { cleanupPaymentScenario, seedEligibleQuickCheckoutScenario, type PaymentScenario } from "./helpers/payment-seed";
import { expectBlockedOn } from "./helpers/waitlist-concurrency";

// HON-215 / 0450: the owner undoes a manual outcome picked by mistake, so the visit can be charged by card.
// The record is retired in place, with a reason and the owner's name, and nothing is deleted.
const LIVE = true;
const TEST_MODE = false;
const REASON = "Tapped e-transfer by mistake; the client pays by card";

const created: string[] = [];
async function scenario(opts = {}): Promise<PaymentScenario> {
  const s = await seedEligibleQuickCheckoutScenario(opts);
  created.push(s.studioId);
  return s;
}
afterAll(async () => {
  for (const id of created) await cleanupPaymentScenario(id).catch(() => undefined);
  await closePool();
});

async function record(userId: string, s: PaymentScenario, method: string, livemode = LIVE) {
  return asUser(userId, async (q) => {
    const fn = method === "waived" ? "waive_appointment_fee($1,$2,4500,'synthetic waiver',$3)" : "record_appointment_settlement($1,$2,$3,4500,null,$4)";
    const args = method === "waived" ? [s.studioId, s.appointmentId, livemode] : [s.studioId, s.appointmentId, method, livemode];
    const r = await q(`select * from public.${fn}`, args);
    return r.rows[0] as { result: string; settlement_id: string };
  });
}

async function undo(userId: string, studioId: string, settlementId: string, reason: string | null = REASON, livemode = LIVE) {
  return asUser(userId, async (q) => {
    const r = await q(`select * from public.undo_appointment_settlement_for_card($1,$2,$3,$4)`, [studioId, settlementId, reason, livemode]);
    return r.rows[0] as { result: string; settlement_id: string | null; retired_at: string | null };
  });
}

async function rows(studioId: string) {
  return (
    await adminQuery(
      `select id, method, amount_cents, recorded_by_practitioner_id, recorded_at, superseded_at,
              superseded_by_settlement_id, retire_reason, retired_by_practitioner_id
         from public.appointment_settlements where studio_id = $1 order by recorded_at`,
      [studioId],
    )
  ).rows as Array<Record<string, unknown>>;
}

/** A fresh `ready` attempt on a second session of the visit, copied from the seeded one. */
async function attemptOnNewSession(s: PaymentScenario, status: string, extra: { refunded?: boolean; livemode?: boolean } = {}) {
  const sessionId = randomUUID();
  const id = randomUUID();
  await adminQuery(
    `insert into public.sessions (id, studio_id, client_id, practitioner_id, modality, appointment_id)
     values ($1,$2,$3,$4,'electrolysis',$5)`,
    [sessionId, s.studioId, s.clientId, s.practitionerId, s.appointmentId],
  );
  await adminQuery(
    `insert into public.payment_charge_attempts
       (id, studio_id, charge_reason, client_id, session_id, appointment_id,
        created_by_practitioner_id, amount_cents, currency, status, stripe_livemode,
        client_payment_method_id, card_authorization_signature_id, stripe_account_id, stripe_payment_intent_id, charged_at,
        refund_status, refund_amount_cents)
     select $1::uuid, studio_id, charge_reason, client_id, $2::uuid, appointment_id,
            created_by_practitioner_id, amount_cents, currency, $3::text, $5::boolean,
            client_payment_method_id, card_authorization_signature_id, coalesce(stripe_account_id, 'acct_undo_synthetic'),
            case when $3::text in ('pending_stripe','succeeded') then 'pi_u_' || left($1::text, 8) end,
            case when $3::text = 'succeeded' then now() end,
            case when $6::boolean then 'succeeded' end,
            case when $6::boolean then amount_cents end
       from public.payment_charge_attempts where studio_id = $4::uuid limit 1`,
    [id, sessionId, status, s.studioId, extra.livemode ?? LIVE, extra.refunded ?? false],
  );
  return id;
}

async function claim(attemptId: string, practitionerId: string) {
  return (
    await adminQuery(`select result from public.claim_session_payment_charge_attempt($1,$2,$3)`, [attemptId, practitionerId, `idem_${attemptId}`])
  ).rows[0].result as string;
}

describe("0450 — the owner undoes a manual outcome and the card can be charged", () => {
  it("e-transfer by mistake: the card claim is refused, the owner undoes, and the card claim then goes through", async () => {
    const s = await scenario({ attempt: "ready" });
    const rec = await record(s.practitionerUserId, s, "paid_e_transfer");
    expect(rec.result).toBe("recorded");
    const before = (await rows(s.studioId))[0];

    const blocked = await attemptOnNewSession(s, "ready");
    expect(await claim(blocked, s.practitionerId)).toBe("settled_externally");

    const out = await undo(s.practitionerUserId, s.studioId, rec.settlement_id);
    expect(out.result).toBe("undone");
    expect(out.settlement_id).toBe(rec.settlement_id);
    expect(out.retired_at).not.toBeNull();

    const fresh = await attemptOnNewSession(s, "ready");
    expect(await claim(fresh, s.practitionerId)).toBe("claimed");

    // The record stays, every attested field unchanged, retired with the reason and the owner's name.
    const after = await rows(s.studioId);
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({
      id: rec.settlement_id,
      method: "paid_e_transfer",
      amount_cents: before.amount_cents,
      recorded_by_practitioner_id: before.recorded_by_practitioner_id,
      superseded_by_settlement_id: null,
      retire_reason: REASON,
      retired_by_practitioner_id: s.practitionerId,
    });
    expect(after[0].recorded_at).toEqual(before.recorded_at);
    expect(after[0].superseded_at).not.toBeNull();
  });

  it.each(["paid_cash", "paid_e_transfer", "paid_other_external", "waived", "still_owes"])(
    "undoes a %s record and leaves the visit with no live outcome",
    async (method) => {
      const s = await scenario();
      const rec = await record(s.practitionerUserId, s, method);
      expect(rec.result).toBe("recorded");
      expect((await undo(s.practitionerUserId, s.studioId, rec.settlement_id)).result).toBe("undone");
      const live = (await rows(s.studioId)).filter((r) => r.superseded_at === null);
      expect(live).toHaveLength(0);
    },
  );

  it("does not touch any charge attempt", async () => {
    const s = await scenario({ attempt: "ready" });
    const rec = await record(s.practitionerUserId, s, "paid_cash");
    const snap = async () =>
      (await adminQuery(`select id, status, cancelled_at, cancelled_reason, updated_at from public.payment_charge_attempts where studio_id=$1 order by id`, [s.studioId])).rows;
    const before = await snap();
    expect((await undo(s.practitionerUserId, s.studioId, rec.settlement_id)).result).toBe("undone");
    expect(await snap()).toEqual(before);
  });

  it("a new outcome can be recorded after the undo, and the undone record stays in the history", async () => {
    const s = await scenario();
    const rec = await record(s.practitionerUserId, s, "paid_e_transfer");
    await undo(s.practitionerUserId, s.studioId, rec.settlement_id);
    const again = await record(s.practitionerUserId, s, "paid_cash");
    expect(again.result).toBe("recorded");
    const all = await rows(s.studioId);
    expect(all.map((r) => r.method)).toEqual(["paid_e_transfer", "paid_cash"]);
    expect(all[0].superseded_at).not.toBeNull();
    expect(all[1].superseded_at).toBeNull();
  });
});

describe("0450 — refusals change nothing", () => {
  async function expectUnchanged(s: PaymentScenario, settlementId: string, run: () => Promise<{ result: string }>, code: string) {
    const before = await rows(s.studioId);
    expect((await run()).result).toBe(code);
    expect(await rows(s.studioId)).toEqual(before);
    expect(before.find((r) => r.id === settlementId)?.superseded_at ?? null).toBeNull();
  }

  it("a practitioner who is not the owner is refused not_owner", async () => {
    const s = await scenario();
    const rec = await record(s.practitionerUserId, s, "paid_cash");
    const member = await seedMember(
      { studioId: s.studioId, userId: s.practitionerUserId, practitionerId: s.practitionerId, clientId: s.clientId },
      "undo-member",
    );
    await expectUnchanged(s, rec.settlement_id, () => undo(member.userId, s.studioId, rec.settlement_id), "not_owner");
  });

  it("another studio's owner gets not_found", async () => {
    const a = await scenario();
    const b = await scenario();
    const rec = await record(a.practitionerUserId, a, "paid_cash");
    await expectUnchanged(a, rec.settlement_id, () => undo(b.practitionerUserId, b.studioId, rec.settlement_id), "not_found");
  });

  it.each([
    ["a missing reason", null],
    ["a blank reason", "   "],
    ["a reason over 500 characters", "x".repeat(501)],
  ])("%s is invalid_input", async (_l, reason) => {
    const s = await scenario();
    const rec = await record(s.practitionerUserId, s, "paid_cash");
    await expectUnchanged(s, rec.settlement_id, () => undo(s.practitionerUserId, s.studioId, rec.settlement_id, reason), "invalid_input");
  });

  it("a record already undone is stale_target, and a superseded record is stale_target", async () => {
    const s = await scenario();
    const rec = await record(s.practitionerUserId, s, "paid_cash");
    expect((await undo(s.practitionerUserId, s.studioId, rec.settlement_id)).result).toBe("undone");
    const before = await rows(s.studioId);
    expect((await undo(s.practitionerUserId, s.studioId, rec.settlement_id)).result).toBe("stale_target");
    expect(await rows(s.studioId)).toEqual(before);

    const t = await scenario();
    const first = await record(t.practitionerUserId, t, "still_owes");
    const corrected = await asUser(t.practitionerUserId, async (q) =>
      (await q(`select * from public.supersede_appointment_settlement($1,$2,'paid_cash',4500,'paid at the desk',null,true)`, [t.studioId, first.settlement_id])).rows[0],
    );
    expect(corrected.result).toBe("corrected");
    expect((await undo(t.practitionerUserId, t.studioId, first.settlement_id)).result).toBe("stale_target");
  });

  it.each([
    ["a succeeded card charge", "succeeded", false],
    ["a fully refunded card charge", "succeeded", true],
    ["a card charge in flight", "pending_stripe", false],
  ])("%s on the visit refuses the undo with card_charge_exists", async (_l, status, refunded) => {
    const s = await scenario({ attempt: "ready" });
    // still_owes is the one live outcome a card charge can follow. Recording it retires the seeded ready attempt.
    const rec = await record(s.practitionerUserId, s, "still_owes");
    await attemptOnNewSession(s, status, { refunded });
    await expectUnchanged(s, rec.settlement_id, () => undo(s.practitionerUserId, s.studioId, rec.settlement_id), "card_charge_exists");
  });

  it("a ready attempt that already reached Stripe refuses the undo", async () => {
    const s = await scenario({ attempt: "ready" });
    const rec = await record(s.practitionerUserId, s, "still_owes");
    const id = await attemptOnNewSession(s, "ready");
    await adminQuery(`update public.payment_charge_attempts set stripe_payment_intent_id = 'pi_evidence_' || left($1::text, 8) where id = $1`, [id]);
    await expectUnchanged(s, rec.settlement_id, () => undo(s.practitionerUserId, s.studioId, rec.settlement_id), "card_charge_exists");
  });

  it("a live card charge refuses even when the caller claims test mode; a test charge refuses only in test mode", async () => {
    const s = await scenario({ attempt: "ready" });
    const rec = await record(s.practitionerUserId, s, "still_owes");
    await attemptOnNewSession(s, "succeeded", { livemode: LIVE });
    await expectUnchanged(s, rec.settlement_id, () => undo(s.practitionerUserId, s.studioId, rec.settlement_id, REASON, TEST_MODE), "card_charge_exists");

    const t = await scenario({ attempt: "ready" });
    const rec2 = await record(t.practitionerUserId, t, "still_owes");
    await attemptOnNewSession(t, "succeeded", { livemode: TEST_MODE });
    await expectUnchanged(t, rec2.settlement_id, () => undo(t.practitionerUserId, t.studioId, rec2.settlement_id, REASON, TEST_MODE), "card_charge_exists");
    expect((await undo(t.practitionerUserId, t.studioId, rec2.settlement_id, REASON, LIVE)).result).toBe("undone");
  });

  it("a plain prepared attempt (never sent) does not refuse the undo", async () => {
    const s = await scenario({ attempt: "ready" });
    const rec = await record(s.practitionerUserId, s, "still_owes");
    await attemptOnNewSession(s, "ready");
    expect((await undo(s.practitionerUserId, s.studioId, rec.settlement_id)).result).toBe("undone");
  });
});

describe("0450 — the history stays append-only", () => {
  it("an undone record cannot be revived, re-pointed, or have its reason or actor rewritten", async () => {
    const s = await scenario();
    const rec = await record(s.practitionerUserId, s, "paid_cash");
    await undo(s.practitionerUserId, s.studioId, rec.settlement_id);
    for (const set of [
      "superseded_at = null, retire_reason = null, retired_by_practitioner_id = null",
      "retire_reason = 'a different reason'",
      `superseded_by_settlement_id = '${randomUUID()}', retire_reason = null, retired_by_practitioner_id = null`,
      "superseded_at = now() + interval '1 day'",
    ]) {
      await expect(adminQuery(`update public.appointment_settlements set ${set} where id = $1`, [rec.settlement_id]), set).rejects.toMatchObject({ code: "23514" });
    }
  });

  it("a live record cannot carry retirement fields, and a retirement needs both a reason and an owner", async () => {
    const s = await scenario();
    const rec = await record(s.practitionerUserId, s, "paid_cash");
    for (const set of [
      `retire_reason = '${REASON}'`,
      `superseded_at = now(), retire_reason = '${REASON}'`,
      `superseded_at = now(), retired_by_practitioner_id = '${s.practitionerId}'`,
      "superseded_at = now()",
    ]) {
      await expect(adminQuery(`update public.appointment_settlements set ${set} where id = $1`, [rec.settlement_id]), set).rejects.toMatchObject({ code: "23514" });
    }
    expect((await rows(s.studioId))[0].superseded_at).toBeNull();
  });

  it("an insert cannot arrive already retired", async () => {
    const s = await scenario();
    await adminQuery(
      `insert into public.appointment_settlements (studio_id, appointment_id, method, amount_cents, recorded_by_practitioner_id, retire_reason, retired_by_practitioner_id)
       values ($1,$2,'paid_cash',4500,$3,$4,$3)`,
      [s.studioId, s.appointmentId, s.practitionerId, REASON],
    );
    const r = (await rows(s.studioId))[0];
    expect(r).toMatchObject({ superseded_at: null, retire_reason: null, retired_by_practitioner_id: null });
  });

  it("history is still never deleted", async () => {
    const s = await scenario();
    const rec = await record(s.practitionerUserId, s, "paid_cash");
    await undo(s.practitionerUserId, s.studioId, rec.settlement_id);
    await expect(adminQuery(`delete from public.appointment_settlements where id = $1`, [rec.settlement_id])).rejects.toMatchObject({ code: "23514" });
  });
});

describe("0450 — grants", () => {
  it("authenticated may execute; anon and service_role may not", async () => {
    const r = await adminQuery(
      `select has_function_privilege('authenticated', p.oid, 'execute') as auth,
              has_function_privilege('anon', p.oid, 'execute') as anon,
              has_function_privilege('service_role', p.oid, 'execute') as svc,
              has_function_privilege('public', p.oid, 'execute') as pub
         from pg_proc p where p.oid = 'public.undo_appointment_settlement_for_card(uuid,uuid,text,boolean)'::regprocedure`,
    );
    expect(r.rows[0]).toEqual({ auth: true, anon: false, svc: false, pub: false });
    await expect(
      asRole("anon", (q) => q(`select * from public.undo_appointment_settlement_for_card($1,$2,$3,true)`, [randomUUID(), randomUUID(), REASON])),
    ).rejects.toMatchObject({ code: "42501" });
  });
});

describe("0450 — concurrency, on the shared appointment lock", () => {
  const pool = new Pool({ connectionString: resolveLocalDbUrl(), max: 4 });
  afterAll(async () => {
    await pool.end();
  });

  it("a card claim holding the key makes the undo wait, and the undo then refuses the charge in flight", async () => {
    const s = await scenario({ attempt: "ready" });
    const rec = await record(s.practitionerUserId, s, "still_owes");
    const attemptId = await attemptOnNewSession(s, "ready");

    const claimer = await pool.connect();
    await claimer.query("begin");
    const claimed = await claimer.query(`select result from public.claim_session_payment_charge_attempt($1,$2,$3)`, [attemptId, s.practitionerId, `idem_${attemptId}`]);
    expect(claimed.rows[0].result).toBe("claimed");

    const undoer = await pool.connect();
    await undoer.query("begin");
    await undoer.query("set local role authenticated");
    await undoer.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: s.practitionerUserId, role: "authenticated" })]);
    const pid = (await undoer.query("select pg_backend_pid() as pid")).rows[0].pid as number;
    const pending = undoer.query(`select * from public.undo_appointment_settlement_for_card($1,$2,$3,true)`, [s.studioId, rec.settlement_id, REASON]);
    await expectBlockedOn(pid, "the undo must wait on the card claim's key");

    await claimer.query("commit");
    claimer.release();
    expect((await pending).rows[0].result).toBe("card_charge_exists");
    await undoer.query("rollback");
    undoer.release();
    expect((await rows(s.studioId))[0].superseded_at).toBeNull();
  });
});
