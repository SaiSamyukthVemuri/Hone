import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, describe, expect, it, vi } from "vitest";
import { enrollCanadianTexting, readCanadianEnrollment } from "@/lib/sms/canadian-enrollment";
import { CANADIAN_ENROLLMENT } from "@/lib/sms/canadian-enrollment-copy";
import { recordedConsent } from "@/lib/sms/setup-consent";
import { resolveStudioSmsSender, smsDestinationScope } from "@/lib/sms/studio-sender";
import { OPEN_CANADA_SQL } from "@/tests/fixtures/shared-texting-sql";
import { adminTx, asRole, closePool, type UserQuery } from "./helpers/harness";
import { inRolledBackTx, rpcOver } from "./helpers/deploy-first";

vi.unmock("@/lib/sms/studio-allowlist");
vi.unmock("@/lib/sms/studio-country");

const UP = readFileSync("supabase/migrations/0732_us_texting_entitlement.sql", "utf8");
const DOWN = readFileSync("supabase/rollbacks/0732_us_texting_entitlement.down.sql", "utf8");
const PILOT_UP = readFileSync("supabase/migrations/0740_us_sms_pilot.sql", "utf8");
const PILOT_DOWN = readFileSync("supabase/rollbacks/0740_us_sms_pilot.down.sql", "utf8");
const inner = (sql: string) => sql.replace(/^begin;$/m, "").replace(/^commit;$/m, "");
const sid = (prefix: string) => prefix + randomBytes(16).toString("hex");
type Studio = { id: string; owner: string };
type NumberClaim = { sender: string; key: string; generation: number; account: string; number: string };

afterAll(closePool);

// All operator and billing cases roll back. Multi-transaction tests use dedicated synthetic studios.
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

async function payStudios(q: UserQuery, ids: string[], country: "US" | "CA" = "US") {
  await q(`select public.claim_hone_studio_plan(p.user_id,p.studio_id,'studio',gen_random_uuid(),'Test owner',$2)
    from public.practitioners p where p.studio_id=any($1::uuid[]) and p.role='owner'`, [ids, country]);
  const paid = await q(`select public.apply_hone_billing_invoice('evt_'||a.id::text, a.id, a.user_id, 'studio',
    'cus_'||a.id::text, 'sub_'||a.id::text, 'in_'||a.id::text, 'initial_paid', now())
    from public.hone_signup_attempts a where a.target_studio_id=any($1::uuid[]) and a.state='open'`, [ids]);
  expect(paid.rows).toHaveLength(ids.length);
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

async function claim(q: UserQuery, s: Studio,
  number = "+1844555" + String(randomInt(10000)).padStart(4, "0")): Promise<NumberClaim> {
  const account = sid("AC");
  await q("insert into public.studio_twilio_accounts (studio_id,account_sid,state) values ($1,$2,'active')", [s.id, account]);
  const row = (await q("select * from public.claim_studio_sms_provisioning($1,$2,'US',null,$3)", [s.id, s.owner, number])).rows[0]!;
  expect(row.result).toBe("claimed");
  return { sender: row.sender_id, key: row.claim_key, generation: row.lease_generation, account, number };
}

async function confirm(q: UserQuery, s: Studio, version = "sms_sender_owner_consent_v12") {
  const { rows } = await q(`select result from public.record_studio_sms_sender_owner_consent(
    $1,$2,$3,'Synthetic carrier disclosure','Synthetic opt in',true,true,
    'select','Fixture','help@harness.local')`, [s.id, s.owner, version]);
  expect(rows).toEqual([{ result: "recorded" }]);
}

const purchase = async (q: UserQuery, s: Studio, c: NumberClaim, oldException = true) =>
  (await q("select answer from public.allow_studio_number_purchase($1,$2,$3,$4)",
    [s.id, c.key, c.generation, oldException])).rows[0]!.answer;
const confirmationStillPermitted = async (q: UserQuery, c: NumberClaim) =>
  (await q("select public.scoped_studio_text_still_permitted($1,'appointment_confirmation') as ok", [c.account])).rows[0]!.ok;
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

const ids = (group: Studio[]) => group.map((s) => s.id);
const owners = (group: Studio[]) => group.map((s) => s.owner);
const otherOwners = (group: Studio[]) => owners([...group.slice(1), group[0]!]);

// Constraint: use the same transaction for the resolver's one table read and every RPC.
function fleetAdmin(q: UserQuery): SupabaseClient {
  return {
    ...rpcOver(q),
    from(table: string) {
      expect(table).toBe("studio_payment_jurisdictions");
      return { select: () => ({ eq: (key: string, id: string) => ({
        async maybeSingle() {
          expect(key).toBe("studio_id");
          const { rows } = await q(`select payment_country, payment_currency
            from public.studio_payment_jurisdictions where studio_id=$1`, [id]);
          return { data: rows[0] ?? null, error: null };
        },
      }) }) };
    },
  } as unknown as SupabaseClient;
}

async function checkCanadianFleet(q: UserQuery, listed: Studio, metered: Studio[], us: Studio[]) {
  const admin = fleetAdmin(q);
  const version = CANADIAN_ENROLLMENT.version;
  const words = [...CANADIAN_ENROLLMENT.lines, CANADIAN_ENROLLMENT.agreement].join(" ");
  const revision = (await q("select enrollment_revision from public.shared_texting_switch")).rows[0]!.enrollment_revision as string;
  const enroll = async (group: Studio[], actors = owners(group)) => (await q(`with answers as materialized (
      select public.enroll_canadian_texting(s.id,s.actor,$3,$4,$5,
        jsonb_build_object('confirmation', t.send_confirmation_sms, 'day', t.send_24h_sms_reminders,
          'hours', t.send_2h_sms_reminders, 'waitlist', t.send_waitlist_invitation_sms)) as answer
      from unnest($1::uuid[],$2::uuid[]) s(id,actor) join public.studios t on t.id = s.id)
    select answer,count(*)::int as n from answers group by answer`, [ids(group), actors, revision, version, words])).rows;
  expect(await enroll(us)).toEqual([{ answer: "not_canadian", n: 20 }]);
  expect(await enroll(metered, otherOwners(metered))).toEqual([{ answer: "not_owner", n: 79 }]);

  const env = { HONE_SMS_STUDIO_ALLOWLIST: listed.id, HONE_SMS_SHARED_SENDER_COUNTRIES: "CA,US", TWILIO_FROM_NUMBER: "+14165550196" };
  const first = metered[0]!;
  vi.stubEnv("HONE_SMS_STUDIO_ALLOWLIST", listed.id);
  try {
    expect(await readCanadianEnrollment(admin, listed.id)).toBeNull();
    expect(await enrollCanadianTexting(admin, {
      studioId: listed.id, ownerUserId: listed.owner, revision, version,
      settings: { confirmation: false, day: false, hours: false, waitlist: false },
    })).toBe("invalid_input");
    expect(await readCanadianEnrollment(admin, first.id)).toEqual({ mode: "general", state: "off", revision });
  } finally {
    vi.unstubAllEnvs();
  }
  expect(await enroll(metered)).toEqual([{ answer: "turned_on", n: 79 }]);
  expect(await enroll(metered)).toEqual([{ answer: "on", n: 79 }]);
  const agreements = await q(`select studio_id, agreed_by, version, words from public.studio_shared_texting_agreements
    where studio_id=any($1::uuid[]) order by studio_id`, [ids([listed, ...metered, ...us])]);
  expect(agreements.rows).toEqual(metered.map((s) => ({ studio_id: s.id, agreed_by: s.owner, version, words }))
    .sort((a, b) => a.studio_id.localeCompare(b.studio_id)));

  for (const studio of [listed, first]) {
    const sender = await resolveStudioSmsSender(admin, studio.id, env);
    if (!sender.ok) throw new Error("Canadian shared sender unavailable");
    expect(sender).toEqual({
      source: "shared", ok: true, senderE164: env.TWILIO_FROM_NUMBER, messagingServiceSid: null,
      account: studio === listed ? { owner: "legacy" } : { owner: "legacy", countedStudio: studio.id },
    });
    expect(smsDestinationScope(sender, env)).toEqual(new Set(["CA"]));
  }
  expect(await resolveStudioSmsSender(admin, us[0]!.id, { ...env, HONE_SMS_STUDIO_ALLOWLIST: us[0]!.id }))
    .toEqual({ ok: false, reason: "no_active_sender" });

  // Constraint: a refused part consumes no allowance for either studio.
  const parts = async (group: Studio[], n: number) => (await q(`select r.decision,count(*)::int as n
    from unnest($1::uuid[]) s(id) cross join lateral public.reserve_shared_texts(s.id,$2) r
    group by r.decision`, [ids(group), n])).rows;
  expect(await parts([listed, ...us], 1)).toEqual([{ decision: "not_on", n: 21 }]);
  expect(await parts(metered, 1)).toEqual([{ decision: "open", n: 79 }]);
  expect(await parts([first], 499)).toEqual([{ decision: "open", n: 1 }]);
  expect(await parts([first], 1)).toEqual([{ decision: "studio_day", n: 1 }]);
  expect(await parts([metered[1]!], 1)).toEqual([{ decision: "open", n: 1 }]);
  const balances = await q(`select studio_id, parts from public.studio_shared_texting_days
    where studio_id=any($1::uuid[]) order by studio_id`, [ids([listed, ...metered, ...us])]);
  expect(balances.rows).toEqual(metered.map((s, i) => ({ studio_id: s.id, parts: i === 0 ? 500 : i === 1 ? 2 : 1 }))
    .sort((a, b) => a.studio_id.localeCompare(b.studio_id)));
}

async function checkUsFleet(q: UserQuery, us: Studio[]) {
  const consent = recordedConsent("toll_free");
  const accept = async (actors: string[]) => (await q(`select r.result,count(*)::int as n
    from unnest($1::uuid[],$2::uuid[]) s(id,actor)
    cross join lateral public.record_studio_sms_sender_owner_consent(
      s.id,s.actor,$3,$4,$5,true,true,'select','Synthetic studio','help@harness.local') r
    group by r.result`, [ids(us), actors, consent.version, consent.second, consent.clientsOptIn])).rows;
  expect(await read(q, us[0]!, "setup", us[1]!.owner)).toBe("not_owner");
  expect(await accept(otherOwners(us))).toEqual([{ result: "not_owner", n: 20 }]);
  expect(await accept(owners(us))).toEqual([{ result: "recorded", n: 20 }]);
  const receipts = await q(`select studio_id, owner_user_id, consent_version, text_test_text, text_clients_opt_in
    from public.studio_sms_sender_owner_consents where studio_id=any($1::uuid[]) order by studio_id`, [ids(us)]);
  expect(receipts.rows).toEqual(us.map((s) => ({
    studio_id: s.id, owner_user_id: s.owner, consent_version: consent.version,
    text_test_text: consent.second, text_clients_opt_in: consent.clientsOptIn,
  })).sort((a, b) => a.studio_id.localeCompare(b.studio_id)));

  const phones = await q(`select candidate from (
      select '+18335550' || suffix::text as candidate from generate_series(100,199) suffix
    ) pool where not exists (select 1 from public.studio_sms_senders s
      where pool.candidate in (s.phone_number, s.claimed_phone_number))
    order by candidate limit 6`);
  expect(phones.rows).toHaveLength(6);
  // Constraint: stop at the first refusal. Pending permissions stay unfulfilled.
  for (const [i, studio] of us.slice(0, 6).entries()) {
    const c = await claim(q, studio, phones.rows[i]!.candidate as string);
    expect(await purchase(q, studio, c, false)).toBe(i < 5 ? "allowed" : "day_limit");
    if (i === 0) expect(await purchase(q, studio, c, false)).toBe("reconcile");
    expect(await reserve(q, c)).toBe("not_on");
    expect(await confirmationStillPermitted(q, c)).toBe(false);
  }
  expect((await q(`select b.studio_id,o.outcome from public.studio_number_purchases b
    left join public.us_texting_number_orders o using (claim_key)
    where b.studio_id=any($1::uuid[]) order by b.studio_id`, [ids(us)])).rows)
    .toEqual(ids(us.slice(0, 5)).sort().map((studio_id) => ({ studio_id, outcome: "pending" })));
  expect((await q(`select public.us_texting_entitlement(s.id,'filing',s.actor) as filing,
      public.us_texting_entitlement(s.id,'send',null) as delivery,count(*)::int as n
    from unnest($1::uuid[],$2::uuid[]) s(id,actor) group by 1,2`, [ids(us), owners(us)])).rows)
    .toEqual([{ filing: "out_of_scope", delivery: "out_of_scope", n: 20 }]);
}

describe("0732 and 0733 under the default limits", () => {
  it("isolates 80 Canadian and 20 US paid studios without activating a new sender or changing switches", () => inRolledBackTx(async (q) => {
    const limits = async () => (await q(`select numbers_per_day,numbers_held,studio_day_parts
      from public.texting_limit_settings for update`)).rows;
    const defaults = [{ numbers_per_day: 5, numbers_held: 25, studio_day_parts: 500 }];
    expect(await limits()).toEqual(defaults);
    await decide(q, 0, "all");
    await decide(q, 1, "provision_all");
    const operator = randomUUID();
    for (const mode of ["controlled", "general"]) {
      const { rows } = await q(`select public.configure_canadian_enrollment($1,'{}'::uuid[],enrollment_revision,$2) as revision
        from public.shared_texting_switch`, [mode, operator]);
      expect(rows).toEqual([{ revision: expect.any(String) }]);
    }
    const wasOpen = (await q("select is_open from public.shared_texting_switch")).rows[0]!.is_open;
    expect((await q(OPEN_CANADA_SQL)).rows).toEqual([{ result: wasOpen ? "unchanged" : "opened" }]);
    const canada = await studios(q, 80, "CA");
    const us = await studios(q, 20);
    const all = [...canada, ...us];
    expect(new Set(ids(all)).size).toBe(100);
    expect(new Set(owners(all)).size).toBe(100);
    await payStudios(q, ids(canada), "CA");
    await payStudios(q, ids(us));
    const paid = await q(`select a.payment_country, public.us_texting_entitlement(s.id,'setup',s.actor) as setup,
        count(distinct s.id)::int as n from unnest($1::uuid[],$2::uuid[]) s(id,actor)
      join public.hone_signup_attempts a on a.target_studio_id=s.id and a.user_id=s.actor
      where a.state='paid' and public.studio_has_running_plan(s.id) group by 1,2 order by 1`, [ids(all), owners(all)]);
    expect(paid.rows).toEqual([
      { payment_country: "CA", setup: "not_us", n: 80 },
      { payment_country: "US", setup: "paid", n: 20 },
    ]);

    // Constraint: each actor set includes an active practitioner who owns another studio.
    const staff = await q(`insert into public.practitioners (id,studio_id,user_id,display_name,email,role,active)
      select gen_random_uuid(),s.id,u.id,'Synthetic staff',u.email,'practitioner',true
      from unnest($1::uuid[],$2::uuid[]) s(id,actor) join auth.users u on u.id=s.actor`,
    [[canada[1]!.id, us[0]!.id], [canada[2]!.owner, us[1]!.owner]]);
    expect(staff.rowCount).toBe(2);
    const switches = async () => (await q(`select id,send_confirmation_sms,send_24h_sms_reminders,
      send_2h_sms_reminders,send_waitlist_invitation_sms from public.studios where id=any($1::uuid[]) order by id`, [ids(all)])).rows;
    const before = await switches();
    expect(before).toHaveLength(100);
    await checkCanadianFleet(q, canada[0]!, canada.slice(1), us);
    await checkUsFleet(q, us);
    expect(await switches()).toEqual(before);
    expect(await limits()).toEqual(defaults);
    expect((await q(`select status,phone_number_sid,count(*)::int as n from public.studio_sms_senders
      where studio_id=any($1::uuid[]) group by 1,2`, [ids(all)])).rows)
      .toEqual([{ status: "provisioning", phone_number_sid: null, n: 6 }]);
  }), 30000);
});

describe("0732 US enrollment and payment are separate decisions", () => {
  it("uses explicit legacy only before the first decision, then one, many, or all eligible studios", () => inRolledBackTx(async (q) => {
    const group = await studios(q, 100);
    const first = group[0]!;
    const second = group[1]!;
    const canada = await make(q, "CA");
    expect(await read(q, first)).toBe("legacy");
    const ids = group.map((s) => s.id);
    // Exercise the real 0601 flow for each fictional studio. No numbers are ordered.
    await payStudios(q, ids);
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
  it("retains the old decision but requires the current terms before a new number order", () => inRolledBackTx(async (q) => {
    const s = await make(q);
    const c = await claim(q, s);
    await decide(q, 0, "all");
    await decide(q, 1, "provision_all");
    await sponsor(q, 2, s, await agreement(q, s));
    await confirm(q, s, "sms_sender_owner_consent_v11");
    expect(await purchase(q, s, c)).toBe("no_plan");
    expect((await q("select 1 from public.studio_number_purchases where studio_id=$1", [s.id])).rows).toEqual([]);
    await confirm(q, s);
    expect(await purchase(q, s, c)).toBe("allowed");
    expect(await purchase(q, s, c)).toBe("reconcile");
    const rows = await q("select consent_version from public.studio_sms_sender_owner_consents where studio_id=$1 order by consent_version", [s.id]);
    expect(rows.rows).toEqual([{ consent_version: "sms_sender_owner_consent_v11" }, { consent_version: "sms_sender_owner_consent_v12" }]);
  }));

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
    expect(await purchase(q, s, c, true)).toBe("reconcile");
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
    expect(await confirmationStillPermitted(q, c)).toBe(true);
    await decide(q, 6, "revoke", s.id);
    expect(await confirmationStillPermitted(q, c)).toBe(false);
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
    expect(await confirmationStillPermitted(q, c)).toBe(true);
    await q("update public.hone_renewal_invoices set failed_at=now()-interval '169 hours' where attempt_id=$1", [paid]);
    expect(await confirmationStillPermitted(q, c)).toBe(false);
    expect(await reserve(q, c)).toBe("not_on");
    await q("update public.hone_renewal_invoices set paid=true where attempt_id=$1", [paid]);
    expect(await reserve(q, c)).toBe("open");
    expect(await confirmationStillPermitted(q, c)).toBe(true);
    await q("update public.hone_signup_attempts set canceled_at=now() where id=$1", [paid]);
    expect(await confirmationStillPermitted(q, c)).toBe(false);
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

async function orderReady(q: UserQuery) {
  const s = await make(q);
  const c = await claim(q, s);
  await confirm(q, s);
  await decide(q, 0, "all");
  await decide(q, 1, "provision_all");
  await sponsor(q, 2, s, await agreement(q, s));
  return { s, c };
}

async function reclaim(q: UserQuery, s: Studio, c: NumberClaim, failure: string): Promise<NumberClaim> {
  const fail = await q("select public.fail_studio_sms_provisioning($1,$2,$3,$4) as answer", [s.id, c.key, c.generation, failure]);
  expect(fail.rows).toEqual([{ answer: "failed" }]);
  const { rows } = await q("select * from public.claim_studio_sms_provisioning($1,$2,'US',null,$3)", [s.id, s.owner, c.number]);
  expect(rows[0]).toMatchObject({ result: "claimed", claim_key: c.key, sender_id: c.sender, lease_generation: c.generation + 1 });
  return { ...c, generation: c.generation + 1 };
}

const refusal = async (q: UserQuery, s: Studio, c: NumberClaim, status = 400, code = 21422) =>
  (await q("select public.record_us_number_purchase_refusal($1,$2,$3,$4,$5) as accepted",
    [s.id, c.key, c.generation, status, code])).rows[0]!.accepted;

describe("0732 US number order continuity", () => {
  it("measures 100 settled US claims and a held 101st under a separate disposable policy", () => inRolledBackTx(async (q) => {
    const defaults = [{ numbers_per_day: 5, numbers_held: 25 }];
    const limits = async () => (await q("select numbers_per_day,numbers_held from public.texting_limit_settings for update")).rows;
    expect(await limits()).toEqual(defaults);
    expect((await q("select count(*)::int as n from public.studio_number_purchases")).rows).toEqual([{ n: 0 }]);
    const group = await studios(q, 101);
    const ids = group.map((s) => s.id);
    const phones = (await q(`select candidate from (
      select '+1' || area || '5550' || suffix::text as candidate
      from unnest(array['833','844','855','866','877','888']) area cross join generate_series(100,199) suffix
    ) pool where not exists (select 1 from public.studio_sms_senders s where s.phone_number=pool.candidate)
       order by candidate limit 102`)).rows.map((r) => r.candidate as string);
    expect(phones).toHaveLength(102);
    await decide(q, 0, "all");
    await decide(q, 1, "provision_all");
    const counts = async () => (await q(`select public.us_texting_entitlement(p.studio_id,'purchase',p.user_id) as decision,
      count(*)::int as n from public.practitioners p where p.studio_id=any($1::uuid[]) and p.role='owner'
      group by 1 order by 1`, [ids])).rows;
    expect(await counts()).toEqual([{ decision: "no_plan", n: 101 }]);
    const first = await claim(q, group[0]!, phones[0]!);
    await confirm(q, group[0]!);
    expect(await purchase(q, group[0]!, first)).toBe("no_plan");
    await payStudios(q, ids);
    expect(await counts()).toEqual([{ decision: "paid", n: 101 }]);

    for (const [i, s] of group.entries()) {
      let c = i === 0 ? first : await claim(q, s, phones[i]!);
      const repeat = async (phone: string) => (await q(
        "select result,claim_key,lease_generation from public.claim_studio_sms_provisioning($1,$2,'US',null,$3)",
        [s.id, s.owner, phone])).rows;
      expect(await repeat(c.number)).toEqual([{ result: "claim_held", claim_key: null, lease_generation: null }]);
      expect(await repeat(phones[101]!)).toEqual([{ result: "number_mismatch", claim_key: null, lease_generation: null }]);
      if (i !== 0) {
        expect(await purchase(q, s, c)).toBe("no_plan");
        await confirm(q, s);
      }
      const attempt = async () => (await q("select * from public.allow_studio_number_purchase($1,$2,$3,false)",
        [s.id, c.key, c.generation])).rows;
      if (i === 5 || i === 25 || i === 100) {
        const denied = [{ answer: i === 5 ? "day_limit" : "held_limit", bought_today: i, held_now: i }];
        expect(await attempt()).toEqual(denied);
        expect(await attempt()).toEqual(denied);
        expect((await q("select count(*)::int as n from public.us_texting_number_orders where claim_key=$1", [c.key])).rows)
          .toEqual([{ n: 0 }]);
        if (i === 100) break;
        if (i === 5) await q("update public.texting_limit_settings set numbers_per_day=101");
        if (i === 25) await q("update public.texting_limit_settings set numbers_held=100");
        expect(await limits()).toEqual([{ numbers_per_day: 101, numbers_held: i === 5 ? 25 : 100 }]);
      }
      const allowed = [{ answer: "allowed", bought_today: i + 1, held_now: i + 1 }];
      expect(await attempt()).toEqual(allowed);
      if (i === 0) {
        expect(await refusal(q, s, c)).toBe(true);
        expect(await purchase(q, s, c)).toBe("reconcile");
        c = await reclaim(q, s, c, "purchase_refused");
        expect(await attempt()).toEqual(allowed);
      }
      if (i === 1) c = await reclaim(q, s, c, "provider_timeout");
      expect(await attempt()).toEqual([{ answer: "reconcile", bought_today: i + 1, held_now: i + 1 }]);
      await park(q, s, c);
      expect(await purchase(q, s, c)).toBe("lease_lost");
    }
    expect((await q(`select count(*)::int as purchases, count(distinct p.studio_id)::int as studios,
      count(distinct p.account_sid)::int as accounts, count(distinct s.phone_number)::int as chosen,
      count(distinct s.phone_number_sid)::int as purchased, count(distinct s.messaging_service_sid)::int as services,
      count(*) filter (where s.claimed_phone_number=f.chosen and s.phone_number=f.chosen and s.status='awaiting_verification'
        and o.outcome='bound' and o.settled_at is not null and s.provisioned_at is not null)::int as settled
      from unnest($1::uuid[],$2::text[]) f(id,chosen)
      join public.studio_number_purchases p on p.studio_id=f.id
      join public.studio_sms_senders s on s.studio_id=p.studio_id and s.provisioning_claim_key=p.claim_key and s.account_sid=p.account_sid
      left join public.us_texting_number_orders o on o.claim_key=p.claim_key and o.outcome='bound'`, [ids, phones.slice(0, 101)])).rows)
      .toEqual([{ purchases: 100, studios: 100, accounts: 100, chosen: 100, purchased: 100, services: 100, settled: 100 }]);
    expect((await q("select outcome,count(*)::int as n from public.us_texting_number_orders group by 1 order by 1")).rows)
      .toEqual([{ outcome: "bound", n: 100 }, { outcome: "refused", n: 1 }]);
    expect((await q(`select s.status, s.claimed_phone_number=$2 as frozen, p.claim_key is null as unreserved,
      s.phone_number_sid is null as unpurchased from public.studio_sms_senders s
      left join public.studio_number_purchases p on p.studio_id=s.studio_id where s.studio_id=$1`, [ids[100], phones[100]])).rows)
      .toEqual([{ status: "provisioning", frozen: true, unreserved: true, unpurchased: true }]);
    await q("update public.texting_limit_settings set numbers_per_day=5,numbers_held=25");
    expect(await limits()).toEqual(defaults);
  }), 60_000);

  it("reconciles an unacknowledged order after takeover, then accepts only the exact recovered number", () => inRolledBackTx(async (q) => {
    const { s, c } = await orderReady(q);
    expect(await purchase(q, s, c)).toBe("allowed");
    const retry = await reclaim(q, s, c, "provider_timeout");
    expect(await purchase(q, s, retry)).toBe("reconcile");
    expect(await refusal(q, s, c)).toBe(false);
    expect(await refusal(q, s, retry)).toBe(false);
    const wrongNumber = c.number === "+18445550123" ? "+18445550124" : "+18445550123";
    const bind = await q("select public.park_studio_sms_toll_free_for_verification($1,$2,$3,$4,$5,$6) as result",
      [s.id, c.key, retry.generation, wrongNumber, sid("PN"), sid("MG")]);
    expect(bind.rows).toEqual([{ result: "conflict" }]);
    expect(await purchase(q, s, retry)).toBe("reconcile");
    await park(q, s, retry);
    expect((await q("select lease_generation,outcome from public.us_texting_number_orders where claim_key=$1", [c.key])).rows)
      .toEqual([{ lease_generation: c.generation, outcome: "bound" }]);
  }));

  it("a lost response never permits releasing an empty-looking order, even after the caller writes a failure", () => inRolledBackTx(async (q) => {
    const { s, c } = await orderReady(q);
    expect(await purchase(q, s, c)).toBe("allowed");
    await q("select public.fail_studio_sms_provisioning($1,$2,$3,'number_no_longer_available')", [s.id, c.key, c.generation]);
    await denies(q, () => q("select public.release_unpurchased_studio_sms_claim($1,$2,$3,$4,$5)",
      [s.id, s.owner, c.sender, c.key, c.generation]));
    expect((await q("select status from public.studio_sms_senders where id=$1", [c.sender])).rows).toEqual([{ status: "error" }]);
  }));

  it("requires a fresh generation after a proven refusal, even when a client replays a response", () => inRolledBackTx(async (q) => {
    const { s, c } = await orderReady(q);
    expect(await refusal(q, s, c)).toBe(false);
    expect(await purchase(q, s, c)).toBe("allowed");
    expect(await refusal(q, s, c, 503)).toBe(false);
    expect(await refusal(q, s, c, 400, -1)).toBe(false);
    expect(await refusal(q, { ...s, id: randomUUID() }, c)).toBe(false);
    expect(await refusal(q, s, { ...c, generation: c.generation + 1 })).toBe(false);
    expect(await refusal(q, s, c, 402, 20099)).toBe(true);
    expect(await refusal(q, s, c)).toBe(false);
    expect(await purchase(q, s, c)).toBe("reconcile");
    const retry = await reclaim(q, s, c, "purchase_refused");
    expect(await purchase(q, s, retry)).toBe("allowed");
    expect(await refusal(q, s, c)).toBe(false);
    expect(await purchase(q, s, retry)).toBe("reconcile");
    expect((await q(`select lease_generation,outcome,http_status,refusal_code from public.us_texting_number_orders
      where claim_key=$1 order by lease_generation`, [c.key])).rows).toEqual([
      { lease_generation: c.generation, outcome: "refused", http_status: 402, refusal_code: 20099 },
      { lease_generation: retry.generation, outcome: "pending", http_status: null, refusal_code: null },
    ]);
    expect((await q("select count(*)::int as n from public.studio_number_purchases where claim_key=$1", [c.key])).rows)
      .toEqual([{ n: 1 }]);
  }));

  it("keeps a number lost before purchase releasable only with a real decline", () => inRolledBackTx(async (q) => {
    const { s, c } = await orderReady(q);
    expect(await purchase(q, s, c)).toBe("allowed");
    expect(await refusal(q, s, c)).toBe(true);
    await q("select public.fail_studio_sms_provisioning($1,$2,$3,'number_no_longer_available')", [s.id, c.key, c.generation]);
    const released = await q("select public.release_unpurchased_studio_sms_claim($1,$2,$3,$4,$5) as result",
      [s.id, s.owner, c.sender, c.key, c.generation]);
    expect(released.rows).toEqual([{ result: "released" }]);
  }));

  it("a refusal cannot authorize a different lease, a suspended account, revoked funding or a stale owner", () => inRolledBackTx(async (q) => {
    const { s, c } = await orderReady(q);
    expect(await purchase(q, s, c)).toBe("allowed");
    expect(await refusal(q, s, c)).toBe(true);
    const retry = await reclaim(q, s, c, "purchase_refused");
    expect(await purchase(q, s, c)).toBe("lease_lost");
    await q("select public.set_studio_twilio_account_state($1,'suspended')", [s.id]);
    expect(await purchase(q, s, retry)).toBe("lease_lost");
    await q("select public.set_studio_twilio_account_state($1,'active')", [s.id]);
    await q("update auth.users set banned_until=now()+interval '1 hour' where id=$1", [s.owner]);
    expect(await purchase(q, s, retry)).toBe("no_plan");
    await q("update auth.users set banned_until=null where id=$1", [s.owner]);
    await decide(q, 3, "revoke", s.id);
    expect(await purchase(q, s, retry)).toBe("no_plan");
    expect((await q("select count(*)::int as n from public.us_texting_number_orders where claim_key=$1", [c.key])).rows)
      .toEqual([{ n: 1 }]);
  }));

  it("an abandoned preparation with no dispatch record can start once under the next lease", () => inRolledBackTx(async (q) => {
    const { s, c } = await orderReady(q);
    const retry = await reclaim(q, s, c, "provider_unavailable");
    expect(await purchase(q, s, retry)).toBe("allowed");
    expect(await purchase(q, s, c)).toBe("lease_lost");
    expect(await purchase(q, s, retry)).toBe("reconcile");
    await inRolledBackTx(async (other) => {
      await expect(other("select 1 from public.texting_limit_settings for update nowait", [])).rejects.toMatchObject({ code: "55P03" });
    });
  }));

  it("does not turn a 0723 permission into proof that the old application never bought", () => inRolledBackTx(async (q) => {
    const s = await make(q);
    const c = await claim(q, s);
    await confirm(q, s);
    expect(await purchase(q, s, c)).toBe("allowed");
    expect(await purchase(q, s, c)).toBe("allowed");
    await decide(q, 0, "all");
    await decide(q, 1, "provision_all");
    await sponsor(q, 2, s, await agreement(q, s));
    expect(await purchase(q, s, c)).toBe("reconcile");
    expect(await refusal(q, s, c)).toBe(false);
    await park(q, s, c);
  }));

  it("keeps 0723 behavior for a Canadian subaccount under US enrollment", () => inRolledBackTx(async (q) => {
    const s = await make(q, "CA");
    await decide(q, 0, "all");
    await decide(q, 1, "provision_all");
    const account = sid("AC");
    await q("insert into public.studio_twilio_accounts (studio_id,account_sid,state) values ($1,$2,'active')", [s.id, account]);
    const number = "+1416555" + String(randomInt(10000)).padStart(4, "0");
    const row = (await q("select * from public.claim_studio_sms_provisioning($1,$2,'CA','416',$3)", [s.id, s.owner, number])).rows[0]!;
    expect(row.result).toBe("claimed");
    const c = { sender: row.sender_id, key: row.claim_key, generation: row.lease_generation, account, number };
    expect(await purchase(q, s, c)).toBe("allowed");
    expect(await purchase(q, s, c)).toBe("allowed");
    expect(await refusal(q, s, c)).toBe(false);
    expect((await q("select count(*)::int as n from public.us_texting_number_orders where claim_key=$1", [c.key])).rows)
      .toEqual([{ n: 0 }]);
  }));
});

describe("0732 operational boundary and rollback", () => {
  it.each(["anon", "authenticated", "service_role"] as const)("%s cannot read or change the journal", async (role) => {
    await expect(asRole(role, (q) => q("select action from public.us_texting_decisions"))).rejects.toMatchObject({ code: "42501" });
    await expect(asRole(role, (q) => q("select claim_key from public.us_texting_number_orders"))).rejects.toMatchObject({ code: "42501" });
    await expect(asRole(role, (q) => q("update public.us_texting_number_orders set outcome='refused'"))).rejects.toMatchObject({ code: "42501" });
    const check = () => asRole(role, (q) => q("select public.record_us_number_purchase_refusal($1,'fictional',1,400,21422) as accepted", [randomUUID()]));
    if (role === "service_role") expect((await check()).rows).toEqual([{ accepted: false }]);
    else await expect(check()).rejects.toMatchObject({ code: "42501" });
    await expect(asRole(role, (q) => decide(q, 0, "all"))).rejects.toMatchObject({ code: "42501" });
    if (role !== "service_role") {
      await expect(asRole(role, (q) => read(q, { id: randomUUID(), owner: randomUUID() }))).rejects.toMatchObject({ code: "42501" });
    } else {
      expect(await asRole(role, (q) => read(q, { id: randomUUID(), owner: randomUUID() }))).toBe("legacy");
    }
  });

  it("round trips on the unconfigured schema and refuses to discard any decision, even off", () => inRolledBackTx(async (q) => {
    await q(inner(PILOT_DOWN));
    await q(inner(DOWN));
    expect((await q("select to_regproc('public.claim_confirmed_studio_sms_sender') as f")).rows).toEqual([{ f: null }]);
    expect((await q("select to_regclass('public.us_texting_decisions') as t")).rows).toEqual([{ t: null }]);
    expect((await q("select to_regclass('public.us_texting_number_orders') as t")).rows).toEqual([{ t: null }]);
    expect((await q("select to_regprocedure('public.record_us_number_purchase_refusal(uuid,text,integer,integer,integer)') as f")).rows)
      .toEqual([{ f: null }]);
    await q(inner(UP));
    await decide(q, 0, "off");
    await denies(q, () => q("update public.us_texting_decisions set action='all'"));
    await denies(q, () => q("delete from public.us_texting_decisions"));
    await denies(q, () => q("truncate public.us_texting_decisions"));
    await denies(q, () => q(inner(DOWN)));
    expect((await q("select action from public.us_texting_decisions")).rows).toEqual([{ action: "off" }]);
    await q(inner(PILOT_UP));
    expect((await q("select count(*)::int as n from public.us_sms_pilot_events")).rows).toEqual([{ n: 0 }]);
  }));
});

type ReviewedInput = {
  number?: string;
  senderId?: string;
  revision?: string;
  owner?: string;
  action?: "select" | "connect";
  name?: string;
  help?: string;
  version?: string;
  country?: string;
  accepted?: boolean;
};

const reviewedNumber = "+18445550131";
const shown = recordedConsent("toll_free");
async function reviewClaim(q: UserQuery, s: Studio, opt: ReviewedInput = {}) {
  const { rows } = await q(`select * from public.claim_confirmed_studio_sms_sender(
    $1,$2,$3,null,$4,$5,$13,$6,$7,$8,true,$9,$10,$11,$12)`,
  [s.id, opt.owner ?? s.owner, opt.country ?? "US", opt.number ?? reviewedNumber,
    opt.senderId ?? null, opt.version ?? shown.version, shown.second, shown.clientsOptIn,
    opt.accepted ?? true, opt.action ?? "select", opt.name ?? "Chosen", opt.help ?? "help@chosen.example", opt.revision ?? null]);
  expect(rows).toHaveLength(1);
  return rows[0]!;
}

async function setupClaim(q: UserQuery) {
  const s = await make(q);
  const account = sid("AC");
  await q("insert into public.studio_twilio_accounts (studio_id,account_sid,state) values ($1,$2,'active')", [s.id, account]);
  return { ...s, account };
}

async function receipt(q: UserQuery, s: Studio) {
  const { rows } = await q(`select c.owner_user_id,c.consent_version,c.text_test_text,c.text_clients_opt_in,
      c.sms_display_name,c.help_contact,i.sms_display_name as current_name,i.sms_help_contact as current_help,
      b.claimed_phone_number,b.provisioning_lease_generation
    from public.studio_sms_sender_owner_consents c
    left join public.studio_sms_identities i on i.studio_id=c.studio_id and i.consent_id=c.id
    left join public.studio_sms_senders b on b.studio_id=c.studio_id and b.status<>'released'
    where c.studio_id=$1`, [s.id]);
  return rows;
}

function expectedReceipt(s: Studio, number = reviewedNumber) {
  return { owner_user_id: s.owner, consent_version: shown.version, text_test_text: shown.second,
    text_clients_opt_in: shown.clientsOptIn, sms_display_name: "Chosen", help_contact: "help@chosen.example",
    current_name: "Chosen", current_help: "help@chosen.example", claimed_phone_number: number, provisioning_lease_generation: 1 };
}

describe("0732 approved sender and HELP contact commit together", () => {
  it.each(["anon", "authenticated"] as const)("%s cannot claim or write an identity directly", async (role) => {
    await expect(asRole(role, (q) => reviewClaim(q, { id: randomUUID(), owner: randomUUID() }))).rejects.toMatchObject({ code: "42501" });
  });

  it("only the owner's current reviewed US terms reach the claim, even with no enrollment decisions", () => inRolledBackTx(async (q) => {
    const s = await setupClaim(q);
    const t = await setupClaim(q);
    const ca = await make(q, "CA");
    expect(await reviewClaim(q, ca)).toMatchObject({ result: "not_claimable", claim_key: null });
    for (const [invalid, result] of [
      [{ owner: t.owner }, "not_owner"],
      [{ country: "CA" }, "invalid_input"],
      [{ version: "sms_sender_owner_consent_v11" }, "invalid_input"],
      [{ number: "+14165550129" }, "invalid_input"],
      [{ accepted: false }, "invalid_input"],
      [{ name: "" }, "invalid_input"],
      [{ help: "invalid" }, "invalid_input"],
      [{ senderId: randomUUID() }, "invalid_input"],
      [{ senderId: randomUUID(), revision: "2026-03-16T08:18:00.123456Z" }, "not_claimable"],
    ] as const) {
      expect(await reviewClaim(q, s, invalid)).toMatchObject({ result, sender_id: null, claim_key: null, lease_generation: null });
    }
    for (const studio of [s, t, ca]) expect(await receipt(q, studio)).toEqual([]);
    expect((await q("select id from public.studio_sms_senders where studio_id=any($1::uuid[])", [[s.id,t.id,ca.id]])).rows).toEqual([]);
  }));

  it("recovers a saved legacy local number on the same lease without ordering or enabling it", () => inRolledBackTx(async (q) => {
    const s = await make(q);
    const c = await claim(q, s, "+12125550144");
    const pn = sid("PN");
    const mg = sid("MG");
    expect(await read(q, s)).toBe("legacy");
    expect((await q("select public.finalize_studio_sms_provisioning($1,$2,$3,$4,$5,$6,false) as r",
      [s.id,c.key,c.generation,c.number,pn,mg])).rows).toEqual([{ r: "provisioned_untested" }]);
    expect((await q("select public.fail_studio_sms_provisioning($1,$2,$3,'provider_unavailable') as r",
      [s.id,c.key,c.generation])).rows).toEqual([{ r: "failed" }]);
    const exact = (await q("select updated_at::text as t from public.studio_sms_senders where id=$1", [c.sender])).rows[0]!.t;
    const terms = recordedConsent("dedicated");
    const resume = async (version: string, action: string) => (await q(`select * from public.claim_confirmed_studio_sms_sender(
      $1,$2,'US',null,$3,$4,$5,$6,$7,$8,true,true,$9,'Chosen','help@chosen.example')`,
    [s.id,s.owner,c.number,c.sender,exact,version,terms.second,terms.clientsOptIn,action])).rows[0]!;
    expect(await resume(shown.version, "connect")).toMatchObject({ result: "invalid_input", claim_key: null });
    expect(await resume(terms.version, "select")).toMatchObject({ result: "not_claimable", claim_key: null });
    expect(await receipt(q, s)).toEqual([]);
    expect(await resume(terms.version, "connect")).toMatchObject({
      result: "claimed", claim_key: c.key, sender_id: c.sender, lease_generation: 2,
    });
    expect(await receipt(q, s)).toEqual([{
      ...expectedReceipt(s,c.number), consent_version: terms.version, text_test_text: terms.second,
      text_clients_opt_in: terms.clientsOptIn, provisioning_lease_generation: 2,
    }]);
    expect((await q("select status,phone_number_sid,messaging_service_sid from public.studio_sms_senders where studio_id=$1", [s.id])).rows)
      .toEqual([{ status: "provisioning", phone_number_sid: pn, messaging_service_sid: mg }]);
    expect((await q("select 1 from public.studio_number_purchases where studio_id=$1", [s.id])).rows).toEqual([]);
  }));

  it("rechecks the paid route and current switch in the same transaction, before recording", () => inRolledBackTx(async (q) => {
    const s = await setupClaim(q);
    await decide(q, 0, "all");
    await decide(q, 1, "provision_all");
    expect(await read(q, s)).toBe("no_plan");
    expect(await reviewClaim(q, s)).toMatchObject({ result: "not_claimable", claim_key: null });
    await pay(q, s);
    expect(await read(q, s)).toBe("paid");
    expect(await reviewClaim(q, s, { action: "connect" })).toMatchObject({ result: "not_claimable", claim_key: null });
    await decide(q, 2, "off");
    expect(await reviewClaim(q, s)).toMatchObject({ result: "not_claimable", claim_key: null });
    expect(await receipt(q, s)).toEqual([]);
    await decide(q, 3, "all");
    await q("set local role service_role");
    const first = await reviewClaim(q, s);
    await q("reset role");
    expect(first).toMatchObject({ result: "claimed", sender_status: "provisioning", lease_generation: 1 });
    expect(await receipt(q, s)).toEqual([expectedReceipt(s)]);
    const c = { account: s.account, sender: first.sender_id, key: first.claim_key, generation: 1, number: reviewedNumber };
    expect(await purchase(q, s, c, false)).toBe("allowed");
    expect(await purchase(q, s, c, false)).toBe("reconcile");
  }));

  it("rolls back both writes on a held lease and allows only an owner retry on that attempt", () => inRolledBackTx(async (q) => {
    const s = await setupClaim(q);
    const first = await reviewClaim(q, s);
    expect(first.result).toBe("claimed");
    const latest = async () => (await q("select updated_at::text as stamp from public.studio_sms_senders where id=$1", [first.sender_id])).rows[0]!.stamp;
    const changed = { senderId: first.sender_id, revision: await latest(), name: "Retry", help: "new@retry.example" };
    expect(await reviewClaim(q, s, changed)).toEqual({
      result: "claim_held", sender_id: null, sender_status: null, claim_key: null, lease_generation: null,
    });
    const fail = await q("select public.fail_studio_sms_provisioning($1,$2,1,'provider_unavailable') as r", [s.id, first.claim_key]);
    expect(fail.rows).toEqual([{ r: "failed" }]);
    changed.revision = await latest();
    for (const stale of [{}, { ...changed, revision: "2026-03-16T08:18:00.123456Z" }, { ...changed, senderId: randomUUID() }, { ...changed, number: "+18335550132" },
      { ...changed, action: "connect" as const }]) {
      expect(await reviewClaim(q, s, stale)).toMatchObject({ result: "not_claimable", claim_key: null });
    }
    expect(await receipt(q, s)).toEqual([expectedReceipt(s)]);
    expect(await reviewClaim(q, s, changed)).toMatchObject({
      result: "claimed", sender_id: first.sender_id, claim_key: first.claim_key, lease_generation: 2,
    });
    const audit = await receipt(q, s);
    expect(audit).toHaveLength(2);
    expect(audit).toContainEqual({ ...expectedReceipt(s), current_name: null, current_help: null, provisioning_lease_generation: 2 });
    expect(audit).toContainEqual({ ...expectedReceipt(s), sms_display_name: "Retry", help_contact: "new@retry.example",
      current_name: "Retry", current_help: "new@retry.example", provisioning_lease_generation: 2 });
  }));

  it.each(["provider_unavailable", "provider_resource_mismatch"] as const)(
    "an earlier retry cannot operate on a subsequent failure (%s)", async (why) => {
      const s = await adminTx(setupClaim);
      const phone = why === "provider_unavailable" ? "+18335550137" : "+18335550138";
      const fail = async (q: UserQuery, key: string, generation: number, code: string) => {
        expect((await q("select public.fail_studio_sms_provisioning($1,$2,$3,$4) as r", [s.id,key,generation,code])).rows)
          .toEqual([{ r: "failed" }]);
        return (await q("select updated_at::text as stamp from public.studio_sms_senders where studio_id=$1", [s.id])).rows[0]!.stamp;
      };
      const reviewed = await adminTx(async (q) => {
        const first = await reviewClaim(q, s, { number: phone });
        expect(first.result).toBe("claimed");
        const revision = await fail(q, first.claim_key, 1, "provider_unavailable");
        return { number: phone, senderId: first.sender_id, revision };
      });
      const newest = await adminTx(async (q) => {
        const next = await reviewClaim(q, s, { ...reviewed, name: "Retry owner" });
        expect(next).toMatchObject({ result: "claimed", lease_generation: 2 });
        return fail(q, next.claim_key, 2, why);
      });
      expect(newest).not.toBe(reviewed.revision);
      await inRolledBackTx(async (q) => {
        const stale = { ...reviewed, name: "Old tab", help: "second@other.example" };
        expect(await reviewClaim(q, s, stale)).toMatchObject({ result: "not_claimable", claim_key: null });
        if (why === "provider_resource_mismatch") {
          expect(await reviewClaim(q, s, { ...stale, revision: newest })).toMatchObject({ result: "not_claimable", claim_key: null });
        }
        const audit = await receipt(q, s);
        expect(audit).toHaveLength(2);
        expect(audit.find((r) => r.current_name)).toMatchObject({
          current_name: "Retry owner", current_help: "help@chosen.example", provisioning_lease_generation: 2,
        });
      });
    });

  // Two connections must see a committed synthetic studio. The isolated test
  // database retains the winning receipt. No provider or purchase is involved.
  it.each(["same", "other"] as const)("a second tab choosing the %s number waits and leaves no agreement behind", async (choice) => {
    const s = await adminTx(setupClaim);
    const number = choice === "same" ? "+18335550134" : "+18335550135";
    let otherPid = 0;
    let second: Promise<unknown> = Promise.resolve(null);
    try {
      await adminTx(async (q) => {
        expect(await reviewClaim(q, s, { number })).toMatchObject({ result: "claimed", lease_generation: 1 });
        second = adminTx(async (other) => {
          otherPid = (await other("select pg_backend_pid() as pid")).rows[0]!.pid;
          return reviewClaim(other, s, { number: choice === "same" ? number : "+18335550136",
            name: "Other tab", help: "second@other.example" });
        }).catch(() => null);
        const until = Date.now() + 3000;
        while (Date.now() < until) {
          if (otherPid && (await q("select pg_backend_pid()=any(pg_blocking_pids($1)) as waiting", [otherPid])).rows[0]!.waiting) return;
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        throw new Error("The second claim did not wait for the first");
      });
      expect(await second).toEqual({
        result: "claim_held", sender_id: null, sender_status: null, claim_key: null, lease_generation: null,
      });
      expect(await adminTx((q) => receipt(q, s))).toEqual([expectedReceipt(s, number)]);
      const purchased = await adminTx((q) => q("select 1 from public.studio_number_purchases where studio_id=$1", [s.id]));
      expect(purchased.rows).toEqual([]);
    } finally {
      await second;
    }
  }, 15_000);
});
