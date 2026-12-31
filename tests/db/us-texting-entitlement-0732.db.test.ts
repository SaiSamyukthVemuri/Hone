import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { asRole, closePool, type UserQuery } from "./helpers/harness";
import { inRolledBackTx } from "./helpers/deploy-first";

const UP = readFileSync("supabase/migrations/0732_us_texting_entitlement.sql", "utf8");
const DOWN = readFileSync("supabase/rollbacks/0732_us_texting_entitlement.down.sql", "utf8");
const inner = (sql: string) => sql.replace(/^begin;$/m, "").replace(/^commit;$/m, "");
const sid = (prefix: string) => prefix + randomBytes(16).toString("hex");
type Studio = { id: string; owner: string };
type NumberClaim = { sender: string; key: string; generation: number; account: string; number: string };

afterAll(closePool);

// Every row, including the operator journal and billing entries, rolls back.
// No real owner, provider call, payment, number or message is involved.
async function studios(q: UserQuery, size = 1, country: "US" | "CA" = "US"): Promise<Studio[]> {
  const values = Array.from({ length: size }, () => ({ id: randomUUID(), owner: randomUUID() }));
  const ids = values.map((s) => s.id);
  const owners = values.map((s) => s.owner);
  await q(`insert into auth.users (id,email,email_confirmed_at)
    select u, 'us-0732-' || u::text || '@harness.local', now() from unnest($1::uuid[]) u`, [owners]);
  await q(`insert into auth.identities (provider_id,user_id,identity_data,provider)
    select u.id::text, u.id, jsonb_build_object('sub',u.id::text,'email',u.email,'email_verified',true),'email'
    from auth.users u where u.id = any($1::uuid[])`, [owners]);
  await q(`insert into public.studios (id,name,owner_email)
    select s.id, 'Synthetic US number', u.email from unnest($1::uuid[], $2::uuid[]) s(id, owner_id)
    join auth.users u on u.id = s.owner_id`, [ids, owners]);
  await q(`insert into public.practitioners (id,studio_id,user_id,display_name,email,role,active)
    select gen_random_uuid(), s.id, u.id, 'Synthetic owner', u.email, 'owner', true
    from unnest($1::uuid[], $2::uuid[]) s(id, owner_id) join auth.users u on u.id = s.owner_id`, [ids, owners]);
  const jurisdictions = await q(`select j.out_result from unnest($1::uuid[]) s(id)
    cross join lateral public.set_studio_payment_jurisdiction(s.id,$2,$3,'fixture:db-harness',
      'Synthetic verified onboarding pair',false,'fixture:' || s.id::text) j`, [ids, country, country === "US" ? "usd" : "cad"]);
  expect(jurisdictions.rows).toEqual(values.map(() => ({ out_result: "initialized" })));
  return values;
}

const make = async (q: UserQuery, country: "US" | "CA" = "US") => (await studios(q, 1, country))[0]!;

async function checkout(q: UserQuery, s: Studio): Promise<string> {
  const row = (await q(`select public.claim_hone_studio_plan($1,$2,'studio',gen_random_uuid(),'Test owner','US') as a`,
    [s.owner, s.id])).rows[0]!.a as { id: string; state: string };
  expect(row.state).toBe("open");
  return row.id;
}

async function pay(q: UserQuery, s: Studio): Promise<string> {
  const id = await checkout(q, s);
  await q(`select public.apply_hone_billing_invoice($1,$2,$3,'studio',$4,$5,$6,'initial_paid',now())`,
    ["evt_" + id, id, s.owner, "cus_" + id, "sub_" + id, "in_" + id]);
  expect((await q("select state from public.hone_signup_attempts where id=$1", [id])).rows).toEqual([{ state: "paid" }]);
  return id;
}

async function agreement(q: UserQuery, s: Studio, dated = false): Promise<string> {
  const { rows } = await q(`insert into public.hone_studio_agreements (
      studio_id, version, state, plan, practitioner_limit, receptionist_limit, arrangement, list_price_minor, statement,
      text_version, basis, sent_at, accepted_at, accepted_by, accepted_email, terms_version, privacy_version,
      created_by, created_by_email, free_through, free_ends_at)
    select $1,1,'accepted','studio',3,1,case when $3 then 'free_until' else 'complimentary' end,9900,
      '{"headline":"Fixture","rows":[],"sentences":[]}'::jsonb,'fixture','owner_accepted',now(),now(),u.id,u.email,
      public.current_terms_version(),public.current_privacy_version(),gen_random_uuid(),'operator@harness.local',
      case when $3 then current_date + 1 end, case when $3 then now() + interval '1 day' end
      from auth.users u where u.id = $2 returning id`, [s.id, s.owner, dated]);
  return rows[0]!.id as string;
}

const command = `select public.record_us_texting_decision($1,$2,$3,$4,$5,$6,$7,clock_timestamp() + $8::interval) as revision`;
async function decide(q: UserQuery, rev: number, action: string, studio?: string, owner?: string, agreed?: string,
  duration?: string, decision: string = randomUUID(), actor = "synthetic-operator") {
  const { rows } = await q(command, [rev, action, decision, studio ?? null, actor, owner ?? null, agreed ?? null, duration ?? null]);
  expect(Number(rows[0]!.revision)).toBe(rev + 1);
}
const read = async (q: UserQuery, s: Studio, stage = "setup", owner: string | null = s.owner) =>
  (await q("select public.us_texting_entitlement($1,$2,$3) as r", [s.id, stage, owner])).rows[0]!.r;
const sponsor = (q: UserQuery, rev: number, s: Studio, id: string, duration = "2 days") =>
  decide(q, rev, "sponsor", s.id, s.owner, id, duration);

async function denies(q: UserQuery, attempt: () => Promise<unknown>, code = "23514") {
  await q("savepoint denied");
  await expect(attempt()).rejects.toMatchObject({ code });
  await q("rollback to savepoint denied");
  await q("release savepoint denied");
}

async function claim(q: UserQuery, s: Studio): Promise<NumberClaim> {
  const account = sid("AC");
  const number = "+1844555" + String(randomInt(10000)).padStart(4, "0");
  await q("insert into public.studio_twilio_accounts (studio_id,account_sid,state) values ($1,$2,'active')", [s.id, account]);
  const row = (await q("select * from public.claim_studio_sms_provisioning($1,$2,'US',null,$3)", [s.id, s.owner, number])).rows[0]!;
  expect(row.result).toBe("claimed");
  return { sender: row.sender_id, key: row.claim_key, generation: row.lease_generation, account, number };
}

async function confirm(q: UserQuery, s: Studio) {
  const { rows } = await q(`select result from public.record_studio_sms_sender_owner_consent(
    $1,$2,'sms_sender_owner_consent_v11','Synthetic carrier disclosure','Synthetic opt in',true,true,
    'select','Fixture','help@harness.local')`, [s.id, s.owner]);
  expect(rows).toEqual([{ result: "recorded" }]);
}

const purchase = async (q: UserQuery, s: Studio, c: NumberClaim, oldException = true) =>
  (await q("select answer from public.allow_studio_number_purchase($1,$2,$3,$4)",
    [s.id, c.key, c.generation, oldException])).rows[0]!.answer;
const reserve = async (q: UserQuery, c: NumberClaim) =>
  (await q("select decision from public.reserve_studio_texts($1,1)", [c.account])).rows[0]!.decision;

async function park(q: UserQuery, s: Studio, c: NumberClaim) {
  const { rows } = await q("select public.park_studio_sms_toll_free_for_verification($1,$2,$3,$4,$5,$6) as r",
    [s.id, c.key, c.generation, c.number, sid("PN"), sid("MG")]);
  expect(rows).toEqual([{ r: "awaiting_verification" }]);
}

async function approve(q: UserQuery, s: Studio, c: NumberClaim, expected = "activated") {
  await q(`insert into public.studio_sms_sender_registrations (studio_id,sender_id,phone_number,kind,status)
    values ($1,$2,$3,'toll_free_verification','approved')`, [s.id, c.sender, c.number]);
  expect((await q("select public.activate_verified_studio_sms_sender($1,$2,$3) as r", [s.id, c.sender, c.number])).rows)
    .toEqual([{ r: expected }]);
}

describe("0732 US enrollment and payment are separate decisions", () => {
  it("uses explicit legacy only before the first decision, then one, many, or all eligible studios", () => inRolledBackTx(async (q) => {
    const group = await studios(q, 100);
    const first = group[0]!;
    const second = group[1]!;
    const canada = await make(q, "CA");
    expect(await read(q, first)).toBe("legacy");
    const ids = group.map((s) => s.id);
    // Exercise the real 0601 flow for each fictional studio. No numbers are ordered.
    await q(`select public.claim_hone_studio_plan(p.user_id,p.studio_id,'studio',gen_random_uuid(),'Test owner','US')
      from public.practitioners p where p.studio_id=any($1::uuid[]) and p.role='owner'`, [ids]);
    const paid = await q(`select public.apply_hone_billing_invoice('evt_'||a.id::text, a.id, a.user_id, 'studio',
      'cus_'||a.id::text, 'sub_'||a.id::text, 'in_'||a.id::text, 'initial_paid', now())
      from public.hone_signup_attempts a where a.target_studio_id=any($1::uuid[]) and a.state='open'`, [ids]);
    expect(paid.rows).toHaveLength(100);
    const counts = async () => (await q(`select public.us_texting_entitlement(p.studio_id,'setup',p.user_id) as decision,
      count(*)::int as n from public.practitioners p where p.studio_id=any($1::uuid[]) and p.role='owner'
      group by 1 order by 1`, [ids])).rows;
    await decide(q, 0, "pilot");
    await decide(q, 1, "provision_all");
    expect(await counts()).toEqual([{ decision: "out_of_scope", n: 100 }]);
    await decide(q, 2, "include", first.id);
    expect(await counts()).toEqual([{ decision: "out_of_scope", n: 99 }, { decision: "paid", n: 1 }]);
    await decide(q, 3, "include", second.id);
    expect(await counts()).toEqual([{ decision: "out_of_scope", n: 98 }, { decision: "paid", n: 2 }]);
    expect(await read(q, first, "setup", second.owner)).toBe("not_owner");
    await decide(q, 4, "all");
    expect(await counts()).toEqual([{ decision: "paid", n: 100 }]);
    expect(await read(q, canada)).toBe("not_us");
    await denies(q, () => decide(q, 5, "include", canada.id));
    await decide(q, 5, "exclude", second.id);
    expect(await read(q, second)).toBe("out_of_scope");
    expect(await read(q, first)).toBe("paid");
    await decide(q, 6, "off");
    expect(await counts()).toEqual([{ decision: "out_of_scope", n: 100 }]);
    expect((await q("select count(*)::int as n from public.studio_number_purchases where studio_id=any($1::uuid[])", [ids])).rows)
      .toEqual([{ n: 0 }]);
  }), 30_000);

  it("requires a fresh operator decision, verified owner and present, signed, unexpired arrangement", () => inRolledBackTx(async (q) => {
    const s = await make(q);
    const t = await make(q);
    const dated = await agreement(q, s, true);
    const other = await agreement(q, t);
    await denies(q, () => decide(q, 0, "include", s.id));
    const key = randomUUID();
    await decide(q, 0, "all", undefined, undefined, undefined, undefined, key);
    expect(await read(q, s)).toBe("out_of_scope");
    await decide(q, 1, "provision_all");
    expect(await read(q, s)).toBe("no_plan");
    await denies(q, () => decide(q, 0, "off"), "40001");
    await denies(q, () => decide(q, 2, "off", undefined, undefined, undefined, undefined, key), "23505");
    await denies(q, () => decide(q, 2, "off", undefined, undefined, undefined, undefined, randomUUID(), ""));
    await denies(q, () => sponsor(q, 2, s, other));
    await denies(q, () => sponsor(q, 2, { ...s, owner: t.owner }, dated));
    await denies(q, () => sponsor(q, 2, s, dated, "-1 day"));
    await denies(q, () => sponsor(q, 2, s, dated, "2 days"));
    await sponsor(q, 2, s, dated, "2 hours");
    expect(await read(q, s)).toBe("sponsored");
    expect(await read(q, t)).toBe("no_plan");
    expect(await read(q, s, "purchase", null)).toBe("not_owner");
    expect(await read(q, s, "send", s.owner)).toBe("not_owner");
    expect(await read(q, s, "file_anything")).toBe("unreadable");
    expect(await read(q, s, "filing")).toBe("out_of_scope");
    await q("update auth.users set email_confirmed_at=null where id=$1", [s.owner]);
    expect(await read(q, s)).toBe("not_owner");
    await q("update auth.users set email_confirmed_at=now() where id=$1", [s.owner]);
    await q("update public.hone_studio_agreements set state='ended', closed_at=now() where id=$1", [dated]);
    expect(await read(q, s)).toBe("billing_review");
    expect((await q(`select revision::int,action,operator_ref from public.us_texting_decisions order by revision`)).rows)
      .toEqual([{ revision: 1, action: "all", operator_ref: "synthetic-operator" },
        { revision: 2, action: "provision_all", operator_ref: "synthetic-operator" },
        { revision: 3, action: "sponsor", operator_ref: "synthetic-operator" }]);
  }));

  it("expires without a clock job, even within a long transaction", () => inRolledBackTx(async (q) => {
    const s = await make(q);
    await decide(q, 0, "all");
    await decide(q, 1, "provision_all");
    await sponsor(q, 2, s, await agreement(q, s), "1 second");
    expect(await read(q, s)).toBe("sponsored");
    await q("select pg_sleep(1.05)");
    expect(await read(q, s)).toBe("sponsor_expired");
  }));

  it("will not use a sponsorship while a payment is in flight or held", () => inRolledBackTx(async (q) => {
    const s = await make(q);
    await decide(q, 0, "all");
    await decide(q, 1, "provision_all");
    await sponsor(q, 2, s, await agreement(q, s));
    const attempt = await checkout(q, s);
    expect(await read(q, s)).toBe("billing_review");
    await q(`update public.hone_signup_attempts set last_activity_at=now()-interval '2 hours',
      held_at=now(), held_reason='studio_unavailable', held_invoice='in_'||id::text,
      customer_id='cus_'||id::text, subscription_id='sub_'||id::text where id=$1`, [attempt]);
    expect(await read(q, s)).toBe("billing_review");
  }));
});

describe("0732 last checks on the number, approval and parts", () => {
  it("binds the actor and claim again, including repeated purchases and operator limits", () => inRolledBackTx(async (q) => {
    const s = await make(q);
    const other = await make(q);
    const c = await claim(q, s);
    await decide(q, 0, "all");
    await decide(q, 1, "provision_all");
    await confirm(q, other);
    const agreed = await agreement(q, s);
    expect(await purchase(q, s, c, true)).toBe("no_plan");
    await sponsor(q, 2, s, agreed);
    expect(await purchase(q, s, c, true)).toBe("no_plan");
    await confirm(q, s);
    expect(await purchase(q, other, c)).toBe("lease_lost");
    expect(await purchase(q, s, { ...c, generation: c.generation + 1 })).toBe("lease_lost");
    expect(await purchase(q, s, c, false)).toBe("allowed");
    expect(await purchase(q, s, c, true)).toBe("allowed");
    await q("update public.texting_limit_settings set numbers_per_day=0");
    expect(await purchase(q, s, c)).toBe("day_limit");
    await q("update public.texting_limit_settings set numbers_per_day=5, numbers_held=0");
    expect(await purchase(q, s, c)).toBe("held_limit");
    await q("update public.texting_limit_settings set numbers_held=25");
    await q("select public.set_studio_sms_pause($1,true,'fixture','synthetic pause')", [s.id]);
    expect(await purchase(q, s, c)).toBe("no_plan");
    await q("select public.set_studio_sms_pause($1,false,'fixture','synthetic resume')", [s.id]);
    await decide(q, 3, "revoke", s.id);
    expect(await read(q, s, "purchase")).toBe("sponsor_revoked");
    expect(await purchase(q, s, c, true)).toBe("no_plan");
    expect((await q("select count(*)::int n from public.studio_number_purchases where studio_id=$1", [s.id])).rows)
      .toEqual([{ n: 1 }]);
  }));

  it("requires approval in addition to sponsorship and stops immediately on revocation without blocking STOP", () => inRolledBackTx(async (q) => {
    const s = await make(q);
    const c = await claim(q, s);
    await confirm(q, s);
    await decide(q, 0, "all");
    await decide(q, 1, "provision_all");
    await sponsor(q, 2, s, await agreement(q, s));
    expect(await purchase(q, s, c)).toBe("allowed");
    await park(q, s, c);
    expect(await read(q, s, "filing")).toBe("out_of_scope");
    await decide(q, 3, "filing_pilot");
    expect(await read(q, s, "filing")).toBe("out_of_scope");
    await decide(q, 4, "include", s.id);
    expect(await read(q, s, "filing")).toBe("sponsored");
    expect(await read(q, s, "correction")).toBe("sponsored");
    expect(await reserve(q, c)).toBe("not_on");
    await approve(q, s, c, "launch_held");
    expect(await read(q, s, "launch")).toBe("out_of_scope");
    expect((await q("select status from public.studio_sms_senders where id=$1", [c.sender])).rows)
      .toEqual([{ status: "awaiting_verification" }]);
    await decide(q, 5, "launch_pilot");
    expect(await read(q, s, "launch")).toBe("sponsored");
    expect((await q("select public.activate_verified_studio_sms_sender($1,$2,$3) as r", [s.id, c.sender, c.number])).rows)
      .toEqual([{ r: "activated" }]);
    expect(await reserve(q, c)).toBe("open");
    await q("update public.studio_twilio_accounts set inbound_unchecked_at=now() where account_sid=$1", [c.account]);
    expect(await reserve(q, c)).toBe("unchecked_texts");
    await q("update public.studio_twilio_accounts set inbound_unchecked_at=null where account_sid=$1", [c.account]);
    await decide(q, 6, "revoke", s.id);
    expect(await read(q, s, "send", null)).toBe("sponsor_revoked");
    expect(await reserve(q, c)).toBe("not_on");
    expect((await q("select * from public.resolve_approved_studio_sms_sender($1)", [s.id])).rows).toEqual([]);
    expect((await q("select parts from public.studio_texting_days where account_sid=$1", [c.account])).rows)
      .toEqual([{ parts: 1 }]);
    expect((await q(`select public.record_sms_keyword(p_sender=>$1,p_phone=>'+12125550142',p_kind=>'stop',p_message_sid=>$2) as r`,
      [c.number, sid("SM")])).rows).toEqual([{ r: "recorded" }]);
  }));

  it("a paid subscription in grace cannot buy, even on a previously approved claim", () => inRolledBackTx(async (q) => {
    const s = await make(q);
    await decide(q, 0, "all");
    await decide(q, 1, "provision_all");
    await decide(q, 2, "launch_all");
    await decide(q, 3, "filing_all");
    const paid = await pay(q, s);
    const c = await claim(q, s);
    await confirm(q, s);
    expect(await purchase(q, s, c, false)).toBe("allowed");
    await q("insert into public.hone_renewal_invoices (invoice_id,attempt_id,failed_at) values ($1,$2,now()-interval '1 hour')",
      ["in_late_" + paid, paid]);
    expect(await purchase(q, s, c)).toBe("no_plan");
    await park(q, s, c);
    expect(await read(q, s, "filing")).toBe("no_plan");
    expect(await read(q, s, "correction")).toBe("paid");
    await approve(q, s, c);
    expect(await reserve(q, c)).toBe("open");
    await q("update public.hone_renewal_invoices set failed_at=now()-interval '169 hours' where attempt_id=$1", [paid]);
    expect(await reserve(q, c)).toBe("not_on");
    await q("update public.hone_renewal_invoices set paid=true where attempt_id=$1", [paid]);
    expect(await reserve(q, c)).toBe("open");
    await q("update public.hone_signup_attempts set canceled_at=now() where id=$1", [paid]);
    expect(await reserve(q, c)).toBe("not_on");
  }));

  it("serializes reservations from different subaccounts before either can rely on a stale total", () => inRolledBackTx(async (q) => {
    const a = await claim(q, await make(q));
    expect(await reserve(q, a)).toBe("open");
    await inRolledBackTx(async (other) => {
      const b = await claim(other, await make(other));
      expect((await other(`select pg_try_advisory_xact_lock(hashtextextended('texting_all_month',0)) as available`)).rows)
        .toEqual([{ available: false }]);
      await other("set local lock_timeout='200ms'");
      await denies(other, () => reserve(other, b), "55P03");
      expect((await other("select parts from public.studio_texting_days where account_sid=$1", [b.account])).rows).toEqual([]);
    });
  }));
});

describe("0732 operational boundary and rollback", () => {
  it.each(["anon", "authenticated", "service_role"] as const)("%s cannot read or change the journal", async (role) => {
    await expect(asRole(role, (q) => q("select action from public.us_texting_decisions"))).rejects.toMatchObject({ code: "42501" });
    await expect(asRole(role, (q) => decide(q, 0, "all"))).rejects.toMatchObject({ code: "42501" });
    if (role !== "service_role") {
      await expect(asRole(role, (q) => read(q, { id: randomUUID(), owner: randomUUID() }))).rejects.toMatchObject({ code: "42501" });
    } else {
      expect(await asRole(role, (q) => read(q, { id: randomUUID(), owner: randomUUID() }))).toBe("legacy");
    }
  });

  it("round trips on the unconfigured schema and refuses to discard any decision, even off", () => inRolledBackTx(async (q) => {
    await q(inner(DOWN));
    expect((await q("select to_regclass('public.us_texting_decisions') as t")).rows).toEqual([{ t: null }]);
    await q(inner(UP));
    await decide(q, 0, "off");
    await denies(q, () => q("update public.us_texting_decisions set action='all'"));
    await denies(q, () => q("delete from public.us_texting_decisions"));
    await denies(q, () => q("truncate public.us_texting_decisions"));
    await denies(q, () => q(inner(DOWN)));
    expect((await q("select action from public.us_texting_decisions")).rows).toEqual([{ action: "off" }]);
  }));
});
