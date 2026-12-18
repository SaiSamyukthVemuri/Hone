import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { adminQuery, adminTx, asRole, asUser, closePool, seedStudio } from "./helpers/harness";
import { cleanupPaymentScenario, seedEligibleQuickCheckoutScenario, type PaymentScenario, type SeedOptions } from "./helpers/payment-seed";

// 0434: desk checkout. An active receptionist records cash, e-transfer or other for a completed visit in her studio at exactly the server
// quote. Every owner-only money action stays closed to her, and every other actor is refused.

const RECORD = "select * from public.receptionist_record_appointment_settlement($1,$2,$3,$4,$5,$6)";
const READ = "select * from public.receptionist_visit_checkout($1,$2)";
const created: string[] = [];

type Desk = PaymentScenario & { deskUser: string; receptionistId: string };

async function newUser(label: string): Promise<string> {
  const id = randomUUID();
  await adminQuery("insert into auth.users (id, email) values ($1, $2)", [id, `${label}-${id.slice(0, 8)}@harness.local`]);
  return id;
}
async function addReceptionist(studioId: string, active = true): Promise<{ userId: string; id: string }> {
  const userId = await newUser("desk");
  const r = await adminQuery(
    "insert into public.studio_receptionists (studio_id, user_id, display_name, active, deactivated_at) values ($1,$2,'Synthetic Front Desk',$3,$4) returning id",
    [studioId, userId, active, active ? null : new Date().toISOString()],
  );
  return { userId, id: r.rows[0].id as string };
}
async function desk(opts: SeedOptions = {}): Promise<Desk> {
  const s = await seedEligibleQuickCheckoutScenario({ withCard: false, withSignature: false, withTemplate: false, bookedService: { name: "Desk visit", priceCents: 22500 }, ...opts });
  created.push(s.studioId);
  const r = await addReceptionist(s.studioId);
  return { ...s, deskUser: r.userId, receptionistId: r.id };
}
async function record(user: string, s: PaymentScenario, method = "paid_cash", seen = s.expectedAmountMinor, livemode = false) {
  return asUser(user, async (q) => (await q(RECORD, [s.studioId, s.appointmentId, method, seen, null, livemode])).rows[0] as { result: string; settlement_id: string | null });
}
async function settlements(s: PaymentScenario) {
  return (await adminQuery(
    "select id, method, amount_cents, quoted_amount_cents, recorded_by_practitioner_id, recorded_by_receptionist_id from public.appointment_settlements where studio_id=$1 and appointment_id=$2",
    [s.studioId, s.appointmentId],
  )).rows;
}

afterAll(async () => {
  for (const id of created) await cleanupPaymentScenario(id).catch(() => undefined);
  await closePool();
});

describe("ALLOWED: the desk records an in-person payment at the server's quote", () => {
  it("cash is recorded once, attributed to the receptionist (never the owner), at the quoted amount; a replay returns the same record", async () => {
    const s = await desk({ label: "rec-ok" });
    const first = await record(s.deskUser, s);
    expect(first.result).toBe("recorded");
    const rows = await settlements(s);
    expect(rows).toEqual([{
      id: first.settlement_id, method: "paid_cash", amount_cents: s.expectedAmountMinor, quoted_amount_cents: s.expectedAmountMinor,
      recorded_by_practitioner_id: null, recorded_by_receptionist_id: s.receptionistId,
    }]);
    const again = await record(s.deskUser, s, "paid_other_external");
    expect(again).toMatchObject({ result: "already_settled", settlement_id: first.settlement_id });
    expect(await settlements(s)).toHaveLength(1);
  });
  it("e-transfer and other are recordable too; the read shows the quote, currency and the settled state", async () => {
    const s = await desk({ label: "rec-read" });
    const before = await asUser(s.deskUser, (q) => q(READ, [s.studioId, s.appointmentId]));
    expect(before.rows).toEqual([{ appointment_status: "completed", quoted_amount_cents: s.expectedAmountMinor, currency: "cad", payment_country: "CA", payment: "none", settled_method: null, remaining_cents: null }]);
    expect((await record(s.deskUser, s, "paid_e_transfer")).result).toBe("recorded");
    const after = await asUser(s.deskUser, (q) => q(READ, [s.studioId, s.appointmentId]));
    expect(after.rows[0]).toMatchObject({ payment: "paid", settled_method: "paid_e_transfer" });
  });
});

describe("DENIED: the desk never reports success over, or overwrites, an owner's still-owes or waived record", () => {
  it.each([
    ["still_owes", "select * from public.record_appointment_settlement($1,$2,'still_owes',$3,null,false)", "owner_recorded_still_owes"],
    ["waived", "select * from public.waive_appointment_fee($1,$2,$3,null,false)", "owner_recorded_waived"],
  ])("owner recorded %s: the read shows it, the desk record is refused (also on replay) and the owner's record is unchanged", async (state, ownerSql, refusal) => {
    const s = await desk({ label: `rec-owner-${state}` });
    const owner = await asUser(s.practitionerUserId, async (q) => (await q(ownerSql, [s.studioId, s.appointmentId, s.expectedAmountMinor])).rows[0] as { result: string });
    expect(owner.result).toBe("recorded");
    const before = await settlements(s);
    expect(before).toEqual([expect.objectContaining({ method: state, recorded_by_practitioner_id: s.practitionerId, recorded_by_receptionist_id: null })]);
    expect((await asUser(s.deskUser, (q) => q(READ, [s.studioId, s.appointmentId]))).rows[0]).toMatchObject({ payment: state, settled_method: state });
    for (const method of ["paid_cash", "paid_cash", "paid_other_external"]) {
      expect(await record(s.deskUser, s, method), method).toEqual({ result: refusal, settlement_id: null, recorded_at: null });
    }
    expect(await settlements(s)).toEqual(before);
  });
});

describe("DENIED: owner-only money actions stay closed to the receptionist", () => {
  it("waived and still_owes are owner_only; nothing is written", async () => {
    const s = await desk({ label: "rec-waive" });
    expect((await record(s.deskUser, s, "waived")).result).toBe("owner_only");
    expect((await record(s.deskUser, s, "still_owes")).result).toBe("owner_only");
    expect(await settlements(s)).toEqual([]);
  });
  it("a different amount is a price change: fee_changed, nothing written", async () => {
    const s = await desk({ label: "rec-price" });
    for (const seen of [s.expectedAmountMinor - 1, s.expectedAmountMinor + 500, 0]) expect((await record(s.deskUser, s, "paid_cash", seen)).result, String(seen)).toBe("fee_changed");
    expect(await settlements(s)).toEqual([]);
  });
  it("a prepared card charge is not retired by the desk (that is a void): card_attempt_open, and the attempt stays ready", async () => {
    const s = await desk({ label: "rec-ready", withCard: true, withSignature: true, withTemplate: true, attempt: "ready" });
    expect((await record(s.deskUser, s)).result).toBe("card_attempt_open");
    const a = await adminQuery("select status from public.payment_charge_attempts where studio_id=$1", [s.studioId]);
    expect(a.rows.map((r) => r.status)).toEqual(["ready"]);
    expect(await settlements(s)).toEqual([]);
  });
  it("a visit Hone already holds card money for is refused (card_payment_exists); the read reports it as card", async () => {
    const s = await desk({ label: "rec-card", withCard: true, withSignature: true, withTemplate: true, attempt: "succeeded" });
    expect((await record(s.deskUser, s)).result).toBe("card_payment_exists");
    expect((await asUser(s.deskUser, (q) => q(READ, [s.studioId, s.appointmentId]))).rows[0].payment).toBe("card");
  });
  it("a split-billed visit is refused (visit_billed); split payments stay the owner's", async () => {
    const s = await desk({ label: "rec-billed" });
    await adminQuery(
      "set local session_replication_role = replica; insert into public.visit_bills (studio_id, appointment_id, total_cents, currency, created_by_practitioner_id) values ('" + s.studioId + "','" + s.appointmentId + "'," + s.expectedAmountMinor + ",'cad','" + s.practitionerId + "')",
    );
    expect((await record(s.deskUser, s)).result).toBe("visit_billed");
    expect((await asUser(s.deskUser, (q) => q(READ, [s.studioId, s.appointmentId]))).rows[0].payment).toBe("billed");
  });
  it("a studio collecting tax is refused (tax_owner_only): the desk never records an untaxed sale for it; with collection off it records", async () => {
    const s = await desk({ label: "rec-tax" });
    const was = (await adminQuery("select mode from public.platform_rollouts where key = 'studio_taxes'")).rows[0].mode as string;
    try {
      await adminQuery("update public.platform_rollouts set mode = 'pilot' where key = 'studio_taxes' and mode = 'off'");
      await adminQuery("insert into public.platform_rollout_studios (rollout_key, studio_id) values ('studio_taxes', $1)", [s.studioId]);
      const owner = <T,>(sql: string, params: unknown[]) => asUser(s.practitionerUserId, async (q) => (await q(sql, params)).rows[0] as T);
      expect(await owner("select * from public.set_studio_tax_settings($1,0,'123456789RT0001','2020-01-01'::date)", [s.studioId])).toMatchObject({ result: "saved" });
      await adminQuery("select * from public.record_studio_tax_rules($1,1,'visit_date',false,false,'Synthetic accountant','2026-12-07'::date,'REF-1',$2,'support@example.test')", [s.studioId, randomUUID()]);
      const tax = (await owner<{ studio_tax_id: string }>("select * from public.create_studio_tax($1,'Studio tax',10000,'2020-01-01'::date,true)", [s.studioId])).studio_tax_id;
      for (const { id } of (await adminQuery("select id from public.services where studio_id = $1 and active", [s.studioId])).rows) {
        expect(await owner("select * from public.set_studio_tax_service_choice($1,$2,'named_tax',$3,'exclusive')", [s.studioId, id, tax])).toMatchObject({ result: "saved" });
      }
      expect(await owner("select * from public.set_studio_tax_collection($1,2,true)", [s.studioId])).toMatchObject({ result: "on" });
      expect((await record(s.deskUser, s)).result).toBe("tax_owner_only");
      expect(await settlements(s)).toEqual([]);
      expect(await owner("select * from public.set_studio_tax_collection($1,3,false)", [s.studioId])).toMatchObject({ result: "off" });
      expect((await record(s.deskUser, s)).result).toBe("recorded");
    } finally {
      await adminQuery("delete from public.platform_rollout_studios where rollout_key = 'studio_taxes' and studio_id = $1", [s.studioId]);
      await adminQuery("update public.platform_rollouts set mode = $1 where key = 'studio_taxes'", [was]);
    }
  });
  it("a visit that has not been completed is refused; another studio's appointment id is not found", async () => {
    const s = await desk({ label: "rec-open", appointmentStatus: "confirmed" });
    expect((await record(s.deskUser, s)).result).toBe("not_completed");
    const other = await desk({ label: "rec-other" });
    expect((await record(s.deskUser, { ...other, studioId: s.studioId })).result).toBe("not_found");
  });
  it("the owner's own commands refuse the receptionist: record, adjusted record, waive, supersede, refund, start a bill, record a split payment", async () => {
    const s = await desk({ label: "rec-owner-cmds" });
    expect((await record(s.deskUser, s)).result).toBe("recorded");
    const [live] = await settlements(s);
    const calls: Array<[string, unknown[]]> = [
      ["select * from public.record_appointment_settlement($1,$2,'paid_cash',$3,null,false)", [s.studioId, s.appointmentId, s.expectedAmountMinor]],
      ["select * from public.record_adjusted_appointment_settlement($1,$2,'paid_cash',100,null,false,$3,100,'discount')", [s.studioId, s.appointmentId, s.expectedAmountMinor]],
      ["select * from public.waive_appointment_fee($1,$2,$3,null,false)", [s.studioId, s.appointmentId, s.expectedAmountMinor]],
      ["select * from public.supersede_appointment_settlement($1,$2,'paid_other_external',1,'wrong',null,false)", [s.studioId, live.id]],
      ["select * from public.request_payment_refund($1,$2,null,null,100,'payment_reversal','refund',$3)", [s.studioId, s.appointmentId, randomUUID()]],
      ["select * from public.ensure_visit_bill($1,$2,null,null,false)", [s.studioId, s.appointmentId]],
      ["select * from public.record_visit_external_payment($1,$2,'paid_cash',100,$3,null)", [s.studioId, s.appointmentId, randomUUID()]],
    ];
    // Positive control: the owner's outcome for the SAME call (rolled back) differs, so each refusal is the gate, not a bad argument.
    const ROLLBACK = Symbol("rollback");
    const asOwner = (sql: string, args: unknown[]) => asUser(s.practitionerUserId, async (q) => { const r = await q(sql, args); throw Object.assign(new Error("rollback"), { [ROLLBACK]: `result:${r.rows[0]?.result}` }); })
      .catch((e: { code?: string; [ROLLBACK]?: string }) => e[ROLLBACK] ?? `error:${e.code}`);
    for (const [sql, args] of calls) {
      const out = await asUser(s.deskUser, (q) => q(sql, args)).then((r) => `result:${r.rows[0]?.result}`, (e: { code?: string }) => `error:${e.code}`);
      expect(out, sql).toMatch(/^(error:(42501|P0001|23514|28000)|result:(owner_only|not_owner|not_member|not_authorized))$/);
      expect(await asOwner(sql, args), `owner control: ${sql}`).not.toBe(out);
    }
    expect(await settlements(s)).toEqual([{ ...live }]);
  });
});

describe("DENIED: every other actor is refused by both desk functions (42501), with no write", () => {
  it("another studio's receptionist, an inactive receptionist, the studio's own owner, a stranger, anon and service_role", async () => {
    const s = await desk({ label: "rec-actors" });
    const otherStudio = await seedStudio("rec-actors-other");
    created.push(otherStudio.studioId);
    const otherDesk = await addReceptionist(otherStudio.studioId);
    const inactive = await addReceptionist(s.studioId, false);
    const stranger = await newUser("stranger");
    for (const [label, user] of [["other studio receptionist", otherDesk.userId], ["inactive receptionist", inactive.userId], ["owner", s.practitionerUserId], ["stranger", stranger]] as const) {
      await expect(asUser(user, (q) => q(RECORD, [s.studioId, s.appointmentId, "paid_cash", s.expectedAmountMinor, null, false])), label).rejects.toMatchObject({ code: "42501" });
      await expect(asUser(user, (q) => q(READ, [s.studioId, s.appointmentId])), label).rejects.toMatchObject({ code: "42501" });
    }
    for (const role of ["anon", "service_role"] as const) {
      await expect(asRole(role, (q) => q(RECORD, [s.studioId, s.appointmentId, "paid_cash", s.expectedAmountMinor, null, false]))).rejects.toMatchObject({ code: "42501" });
      await expect(asRole(role, (q) => q(READ, [s.studioId, s.appointmentId]))).rejects.toMatchObject({ code: "42501" });
    }
    expect(await settlements(s)).toEqual([]);
  });
});

describe("the recorder invariant", () => {
  it("exactly one recorder: neither or both is refused; the receptionist column is append-only", async () => {
    const s = await desk({ label: "rec-inv" });
    const ins = "insert into public.appointment_settlements (studio_id, appointment_id, method, amount_cents, recorded_by_practitioner_id, recorded_by_receptionist_id) values ($1,$2,'paid_cash',100,$3,$4)";
    await expect(adminQuery(ins, [s.studioId, s.appointmentId, null, null])).rejects.toMatchObject({ code: "23514" });
    await expect(adminQuery(ins, [s.studioId, s.appointmentId, s.practitionerId, s.receptionistId])).rejects.toMatchObject({ code: "23514" });
    expect((await record(s.deskUser, s)).result).toBe("recorded");
    await expect(adminQuery("update public.appointment_settlements set recorded_by_receptionist_id = null, recorded_by_practitioner_id = $3 where studio_id=$1 and appointment_id=$2", [s.studioId, s.appointmentId, s.practitionerId])).rejects.toMatchObject({ code: "23514" });
  });
  it("a receptionist of another studio cannot be the recorder (composite foreign key)", async () => {
    const s = await desk({ label: "rec-fk" });
    const other = await seedStudio("rec-fk-other");
    created.push(other.studioId);
    const foreign = await addReceptionist(other.studioId);
    await expect(adminQuery(
      "insert into public.appointment_settlements (studio_id, appointment_id, method, amount_cents, recorded_by_receptionist_id) values ($1,$2,'paid_cash',100,$3)",
      [s.studioId, s.appointmentId, foreign.id],
    )).rejects.toMatchObject({ code: "23503" });
  });
});

describe("a concurrent owner repair is serialized with the desk (Codex P2, 0434 status read)", () => {
  it("the desk waits for a command holding the appointment, then re-reads its status: a visit reopened meanwhile is not checked out", async () => {
    const s = await desk({ label: "rec-race" });
    let deskCall: Promise<{ result: string }> | undefined;
    let finishedWhileHeld = false;
    await adminTx(async (q) => {
      // What revert_appointment_outcome does: lock the appointment row, then move completed -> confirmed.
      await q("select 1 from public.appointments where id = $1 for update", [s.appointmentId]);
      await q("update public.appointments set status = 'confirmed' where id = $1", [s.appointmentId]);
      const call = record(s.deskUser, s);
      deskCall = call;
      void call.then(() => { finishedWhileHeld = true; }, () => { finishedWhileHeld = true; });
      await new Promise((resolve) => setTimeout(resolve, 750));
      expect(finishedWhileHeld).toBe(false);
    });
    expect((await deskCall!).result).toBe("not_completed");
    expect(await settlements(s)).toEqual([]);
  });
});

describe("a partial owner-recorded external payment is not shown as paid (Codex P2, 0434 projection)", () => {
  const OWNER_RECORD = "select * from public.record_appointment_settlement($1,$2,'paid_cash',$3,null,false)";
  it("the read reports part paid with what is still owed, and the desk cannot record over it", async () => {
    const s = await desk({ label: "rec-part" });
    const owner = await asUser(s.practitionerUserId, async (q) => (await q(OWNER_RECORD, [s.studioId, s.appointmentId, s.expectedAmountMinor - 5000])).rows[0] as { result: string });
    expect(owner.result).toBe("recorded");
    const read = await asUser(s.deskUser, (q) => q(READ, [s.studioId, s.appointmentId]));
    expect(read.rows[0]).toMatchObject({ payment: "partial", settled_method: "paid_cash", remaining_cents: 5000 });
    expect((await record(s.deskUser, s)).result).toBe("already_settled");
    expect(await settlements(s)).toHaveLength(1);
  });
  it("a full owner-recorded payment still reads as paid, with nothing remaining", async () => {
    const s = await desk({ label: "rec-full" });
    await asUser(s.practitionerUserId, (q) => q(OWNER_RECORD, [s.studioId, s.appointmentId, s.expectedAmountMinor]));
    const read = await asUser(s.deskUser, (q) => q(READ, [s.studioId, s.appointmentId]));
    expect(read.rows[0]).toMatchObject({ payment: "paid", settled_method: "paid_cash", remaining_cents: null });
  });
});
