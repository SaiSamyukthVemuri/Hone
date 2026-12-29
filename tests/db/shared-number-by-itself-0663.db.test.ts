import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.unmock("@/lib/sms/studio-allowlist");
import { agreementFromRow, studioClass } from "@/lib/commercial/agreement";
import { resolveStudioSmsSender } from "@/lib/sms/studio-sender";
import { TURN_ON_TEXTS, turnOnSharedTexting } from "@/lib/sms/shared-texting";
import { E2E_SERVICE_ROLE_KEY, E2E_SUPABASE_URL } from "@/e2e/helpers/local-env";
import { ACCEPTED_PLAN_SQL, HERE_BEFORE_SQL, OPEN_CANADA_SQL } from "@/tests/fixtures/shared-texting-sql";
import { adminQuery, asRole, closePool, verifyAuthUser, type UserQuery } from "./helpers/harness";
import { inRolledBackTx, rpcOver } from "./helpers/deploy-first";
import { canadaAsItIs, textingState } from "./helpers/shared-texting";

const UP = readFileSync("supabase/migrations/0663_shared_number_by_itself.sql", "utf8");
const DOWN = readFileSync("supabase/rollbacks/0663_shared_number_by_itself.down.sql", "utf8");
const inner = (sql: string) => sql.replace(/^begin;$/m, "").replace(/^commit;$/m, "");
const TABLES = ["shared_texting_switch", "studio_shared_texting_agreements", "studio_shared_texting_days"];
const FOR_SERVICE = ["shared_texting_state", "turn_on_shared_texting", "set_shared_texting_open", "shared_texting_limit_state", "reserve_shared_texts", "shared_texting_overview"];
const FOR_NOBODY = ["studio_has_running_plan", "shared_texting_state_if", "shared_texting_count_if", "start_texts_of_new_canadian_studio"];
const FROM = "+16045550163";
const SHARED = { ok: true, source: "shared", messagingServiceSid: null, senderE164: FROM };
const NO_SENDER = { ok: false, reason: "no_active_sender" };

afterAll(closePool);
beforeEach(() => {
  vi.stubEnv("KAPPA_OWNER_ACCEPTANCE", "");
  vi.stubEnv("VERCEL_ENV", "");
});
afterEach(() => vi.unstubAllEnvs());

type Studio = { studioId: string; userId: string; practitionerId: string };
type Made = { country?: "CA" | "US" | null; before?: boolean };

/** The schema as on the day of the release: closed and never opened. Everything is rolled back at the end. */
const onReleaseDay = (act: (q: UserQuery) => Promise<void>) =>
  inRolledBackTx(async (q) => {
    for (const table of ["studio_shared_texting_days", "studio_shared_texting_agreements"]) await q(`delete from public.${table}`);
    await q("delete from public.studios_made_before where moment = 'canada_opening'");
    await q("update public.shared_texting_switch set is_open = false, first_opened_at = null, changed_at = null, changed_by = null");
    await act(q);
  });

// The days are the wrong way round on purpose: nothing may read created_at, which an owner can change.
async function make(q: UserQuery, { country = "CA", before = false }: Made = {}): Promise<Studio> {
  const s = { studioId: randomUUID(), userId: randomUUID(), practitionerId: randomUUID() };
  const email = `owner-${s.userId}@harness.local`;
  await q("insert into auth.users (id, email) values ($1, $2)", [s.userId, email]);
  await q("insert into public.studios (id, name, owner_email, created_at) values ($1, 'Rule studio', $2, case when $3 then now() + interval '90 days' else now() - interval '90 days' end)", [s.studioId, email, before]);
  await q("insert into public.practitioners (id, studio_id, user_id, display_name, email, role, active) values ($1, $2, $3, 'Owner', $4, 'owner', true)", [s.practitionerId, s.studioId, s.userId, email]);
  if (before) await q(HERE_BEFORE_SQL, [s.studioId]);
  if (country) {
    const set = await q("select * from public.set_studio_payment_jurisdiction($1, $2, $3, 'fixture:db-harness', 'Synthetic verified onboarding pair', false, $4)", [s.studioId, country, country === "CA" ? "cad" : "usd", `fixture:${s.studioId}`]);
    expect(set.rows[0]!.out_result).toBe("initialized");
  }
  return s;
}
// 0632 is on Kappa and not on production, so there a studio cannot be closed.
const closingExists = async (q: UserQuery) =>
  (await q("select 1 from information_schema.columns where table_schema = 'public' and table_name = 'studios' and column_name = 'hone_closed_at'")).rows.length === 1;
const plan = (q: UserQuery, s: Studio) => q(ACCEPTED_PLAN_SQL, [s.studioId]);
const count = async (q: UserQuery) => (await q("select public.shared_texting_count_if(true) as n")).rows[0]!.n as number;
const open = async (q: UserQuery) => (await q(OPEN_CANADA_SQL)).rows[0]!.result;
const set = async (q: UserQuery, isOpen: boolean, expected: number) => (await q("select * from public.set_shared_texting_open($1, $2, 'admin:test')", [isOpen, expected])).rows[0];
const press = async (q: UserQuery, s: Studio, by = s.userId) => (await q("select public.turn_on_shared_texting($1, $2, 'shared_texting_agreement_v1', 'The words shown') as r", [s.studioId, by])).rows[0]!.r;
const state = async (q: UserQuery, s: Studio) => (await textingState(s, q))?.state;
const switches = async (q: UserQuery, s: Studio) =>
  (await q("select send_confirmation_sms as confirmation, send_24h_sms_reminders as day, send_2h_sms_reminders as hours from public.studios where id = $1", [s.studioId])).rows[0];
const pause = (q: UserQuery, s: Studio, on: boolean) => q("select public.set_studio_sms_pause($1, $2, 'hone-ops:test', 'Paused for a test')", [s.studioId, on]);
const reserve = async (q: UserQuery, s: Studio, parts = 1) => (await q("select * from public.reserve_shared_texts($1, $2)", [s.studioId, parts])).rows[0] as { decision: string; reached: string[] };
const parts = async (q: UserQuery, s: Studio) => (await q("select coalesce(sum(parts), 0)::int as n from public.studio_shared_texting_days where studio_id = $1", [s.studioId])).rows[0]!.n;
const over = (q: UserQuery) => rpcOver(q) as unknown as SupabaseClient;
async function asReplica(q: UserQuery, act: () => Promise<unknown>) {
  await q("set local session_replication_role = replica");
  await act();
  await q("set local session_replication_role = origin");
}
const ownNumber = (q: UserQuery, s: Studio, number: string, status: "active" | "awaiting_verification") => {
  const hex = () => randomUUID().replace(/-/g, "");
  return asReplica(q, () => q(
    `insert into public.studio_sms_senders
       (studio_id, provider, status, country, claimed_phone_number, phone_number, phone_number_sid, messaging_service_sid, provisioning_claim_key,
        provisioning_claim_at, provisioning_claim_by_practitioner_id, provisioning_lease_generation, provisioned_at, last_test_ok_at, carrier_verified_at, account_owner, account_country)
     values ($1, 'twilio', $7, 'CA', $2, $2, $3, $4, $5, now(), $6, 1, now(), now(), case when $7 = 'active' then now() end, 'legacy', 'CA')`,
    [s.studioId, number, `PN${hex()}`, `MG${hex()}`, `hone-sms-${hex()}`, s.practitionerId, status]));
};

describe("0663: the opening", () => {
  it("Admin can read the accepted plan used by the shared texting journeys", () => onReleaseDay(async (q) => {
    const s = await make(q);
    await plan(q, s);
    const { rows } = await q("select * from public.hone_studio_agreements where studio_id = $1 and state = 'accepted'", [s.studioId]);
    expect(rows).toHaveLength(1);
    const inForce = agreementFromRow(rows[0]!);
    expect(studioClass({ paidPlan: null, inForce, open: null, ending: null }).key).toBe("complimentary");
  }));

  it("before it nobody texts; opening starts no studio that is here today, and the first moment never changes", () => onReleaseDay(async (q) => {
    const here = await make(q, { before: true });
    await plan(q, here);
    await q("update public.studios set send_confirmation_sms = true, send_24h_sms_reminders = true where id = $1", [here.studioId]);
    expect(await state(q, here)).toBe("not_open");
    expect(await count(q), "the number Admin shows before the button is pressed").toBe(0);
    expect(await set(q, true, 0)).toEqual({ result: "opened", studios: 0 });
    expect(await state(q, here), "its switches were on already and still nothing goes out").toBe("off");
    const first = (await q("select first_opened_at from public.shared_texting_switch")).rows[0]!.first_opened_at;

    const listed = async () => (await q("select count(*)::int as n from public.studios_made_before where moment = 'canada_opening'")).rows[0]!.n;
    const [everyone, kept] = [(await q("select count(*)::int as n from public.studios")).rows[0]!.n, await listed()];
    expect(kept, "every studio that is here at the opening is written down").toBe(everyone);

    const made = await make(q);
    await plan(q, made);
    expect(await state(q, made)).toBe("on");
    expect(await set(q, false, 0), "the person saw another number").toEqual({ result: "count_changed", studios: 1 });
    expect(await state(q, made)).toBe("on");
    expect(await set(q, false, 1)).toEqual({ result: "closed", studios: 1 });
    expect([await state(q, made), await state(q, here)]).toEqual(["not_open", "not_open"]);
    expect(await set(q, true, 1)).toEqual({ result: "opened", studios: 1 });
    expect(await listed(), "a second opening adds nobody").toBe(kept);
    expect(await state(q, made)).toBe("on");
    expect((await q("select first_opened_at from public.shared_texting_switch")).rows[0]!.first_opened_at).toEqual(first);
    expect(await set(q, true, 1)).toEqual({ result: "unchanged", studios: 1 });
    for (const bad of ["null, 0, 'admin:test'", "true, null, 'admin:test'", "true, 0, null", "true, 0, 'x'"]) {
      expect((await q(`select result from public.set_shared_texting_open(${bad})`)).rows[0]!.result, bad).toBe("invalid_input");
    }
  }));

  it("a new studio has confirmations and 24-hour reminders on from its first moment; one made while Canada is closed again starts at the next opening by itself", () => onReleaseDay(async (q) => {
    const silent = { confirmation: false, day: false, hours: false };
    expect(await switches(q, await make(q))).toEqual(silent);
    await open(q);
    expect(await switches(q, await make(q))).toEqual({ confirmation: true, day: true, hours: false });
    expect(await switches(q, await make(q, { country: "US" })), "the United States goes its own way").toEqual(silent);
    expect(await switches(q, await make(q, { before: true })), "an older studio that sets its country later").toEqual(silent);
    const before = await count(q);
    await set(q, false, before);
    const waiting = await make(q);
    await plan(q, waiting);
    expect(await switches(q, waiting)).toEqual({ confirmation: true, day: true, hours: false });
    expect(await state(q, waiting)).toBe("not_open");
    expect(await count(q), "Admin counts it before the button is pressed").toBe(before + 1);
    expect(await set(q, true, before), "the person saw a number without it").toEqual({ result: "count_changed", studios: before + 1 });
    expect(await set(q, true, before + 1)).toEqual({ result: "opened", studios: before + 1 });
    expect(await state(q, waiting)).toBe("on");
  }));
});

describe("0663: the rule closes by itself", () => {
  it("no country, another country, no plan, paused, closed: each says why, and texts come back when the reason ends", () => onReleaseDay(async (q) => {
    await open(q);
    expect(await state(q, await make(q, { country: null }))).toBe("not_canadian");
    expect(await state(q, await make(q, { country: "US" }))).toBe("not_canadian");
    expect(await textingState({ studioId: randomUUID() }, q)).toBeUndefined();
    const s = await make(q);
    expect(await state(q, s)).toBe("no_plan");
    await plan(q, s);
    expect(await state(q, s)).toBe("on");
    await pause(q, s, true);
    expect(await state(q, s)).toBe("paused");
    expect(await reserve(q, s), "a pause between finding the number and sending still holds the text").toMatchObject({ decision: "not_on" });
    await pause(q, s, false);
    expect(await state(q, s)).toBe("on");
    if (!(await closingExists(q))) return;
    await asReplica(q, () => q("update public.studios set hone_closed_at = now() where id = $1", [s.studioId]));
    expect(await state(q, s)).toBe("studio_closed");
  }));

  it("stands where 0632 is not applied: in, out and in again without studios.hone_closed_at, and the same answers for every studio", () => onReleaseDay(async (q) => {
    await q("alter table public.studios drop column if exists hone_closed_at cascade");
    for (const file of [DOWN, UP, DOWN, UP]) await q(inner(file));
    await open(q);
    const s = await make(q);
    expect(await state(q, s)).toBe("no_plan");
    await plan(q, s);
    expect(await state(q, s)).toBe("on");
    await pause(q, s, true);
    expect(await state(q, s)).toBe("paused");
    expect(await state(q, await make(q, { country: "US" }))).toBe("not_canadian");
  }));

  it("a plan that ran out: the same instant at which new bookings and charts stop (0605)", () => onReleaseDay(async (q) => {
    await open(q);
    const running = async (s: Studio) => {
      const facts = (await q("select new_work_stops_at as at from public.hone_admin_studio_facts() where studio_id = $1", [s.studioId])).rows[0] as { at: Date | null } | undefined;
      const mayWork = !facts?.at || facts.at.getTime() > Date.now();
      expect((await q("select public.studio_has_running_plan($1) as r", [s.studioId])).rows[0]!.r).toBe(mayWork);
      return mayWork;
    };
    const free = await make(q);
    await plan(q, free);
    expect(await running(free)).toBe(true);
    const until = await make(q);
    await plan(q, until);
    const endsOn = (days: number) => asReplica(q, () => q("update public.hone_studio_agreements set arrangement = 'free_until', free_through = current_date + $2::int, free_ends_at = now() + make_interval(days => $2::int) where studio_id = $1", [until.studioId, days]));
    await endsOn(30);
    expect([await running(until), await state(q, until)]).toEqual([true, "on"]);
    await endsOn(-60);
    expect([await running(until), await state(q, until)]).toEqual([false, "no_plan"]);

    const paying = await make(q);
    await q("update auth.users set email_confirmed_at = now() where id = $1", [paying.userId]);
    await verifyAuthUser(paying.userId, q);
    const claimed = (await q("select public.claim_hone_studio_plan($1, $2, 'studio', gen_random_uuid(), 'Test owner', 'CA') as a", [paying.userId, paying.studioId])).rows[0]!.a as { id: string; state: string };
    expect(claimed.state).toBe("open");
    const n = randomUUID();
    expect((await q("select public.apply_hone_billing_invoice($1, $2, $3, 'studio', $4, $5, $6, 'initial_paid', now()) as r", [`evt_${n}`, claimed.id, paying.userId, `cus_${n}`, `sub_${n}`, `in_${n}`])).rows[0]!.r).toBe("bound_existing");
    expect([await running(paying), await state(q, paying)]).toEqual([true, "on"]);
    await asReplica(q, () => q("update public.hone_signup_attempts set canceled_at = now() - interval '1 minute' where id = $1", [claimed.id]));
    expect([await running(paying), await state(q, paying)]).toEqual([false, "no_plan"]);
  }));
});

describe("0663: the button in Admin", () => {
  it("stops and opens through the API, the way the application calls it", async () => {
    const isOpen = async () => (await adminQuery("select is_open from public.shared_texting_switch")).rows[0]!.is_open as boolean;
    const press = async (open: boolean) => {
      const seen = (await adminQuery("select public.shared_texting_count_if(true) as n")).rows[0]!.n as number;
      const answer = await fetch(`${E2E_SUPABASE_URL}/rest/v1/rpc/set_shared_texting_open`, {
        method: "POST",
        headers: { apikey: E2E_SERVICE_ROLE_KEY, Authorization: `Bearer ${E2E_SERVICE_ROLE_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({ p_open: open, p_expected_studios: seen, p_changed_by: "admin:test" }),
      });
      return { status: answer.status, body: await answer.json(), isOpen: await isOpen() };
    };
    // These presses are not rolled back, and one opening is remembered after the closing.
    const putCanadaBack = await canadaAsItIs();
    try {
      const before = await isOpen();
      for (const open of [!before, before]) {
        expect(await press(open)).toEqual({ status: 200, body: [{ result: open ? "opened" : "closed", studios: expect.any(Number) }], isOpen: open });
      }
    } finally {
      await putCanadaBack();
    }
  });
});

describe("0663: an existing studio turns its texts on alone", () => {
  it("only its own active owner, once, with the words shown; every other state is answered and writes nothing", () => onReleaseDay(async (q) => {
    const [s, other, american, fresh] = [await make(q, { before: true }), await make(q, { before: true }), await make(q, { before: true, country: "US" }), await make(q, { before: true })];
    for (const planned of [s, other]) await plan(q, planned);
    const kept = async () => (await q("select agreed_by, version, words from public.studio_shared_texting_agreements where studio_id = $1", [s.studioId])).rows;
    expect(await press(q, s)).toBe("not_open");
    await open(q);
    expect(await press(q, s, other.userId)).toBe("not_owner");
    expect(await press(q, american)).toBe("not_canadian");
    expect(await press(q, fresh)).toBe("no_plan");
    expect(await kept()).toEqual([]);
    expect(await turnOnSharedTexting(over(q), { studioId: s.studioId, ownerUserId: s.userId })).toBe("turned_on");
    expect(await press(q, s)).toBe("on");
    expect(await kept()).toEqual([{ agreed_by: s.userId, version: TURN_ON_TEXTS.version, words: [...TURN_ON_TEXTS.lines, TURN_ON_TEXTS.agreement].join(" ") }]);
    expect(await switches(q, s)).toEqual({ confirmation: true, day: true, hours: false });
    expect([await state(q, s), await state(q, other)]).toEqual(["on", "off"]);
  }));
});

describe("0663: the sender", () => {
  const LISTED_ELSEWHERE = { TWILIO_FROM_NUMBER: FROM, HONE_SMS_STUDIO_ALLOWLIST: "33333333-3333-4333-8333-333333333333" };

  it("a studio on the list never asks the rule: same sender whether the shared number is open, closed, or 0663 is not there", () => onReleaseDay(async (q) => {
    const s = await make(q, { before: true });
    const listed = { TWILIO_FROM_NUMBER: FROM, HONE_SMS_STUDIO_ALLOWLIST: s.studioId };
    const asked: string[] = [];
    const db = { rpc: (fn: string, args: Record<string, unknown>) => (asked.push(fn), rpcOver(q).rpc(fn, args)) } as unknown as SupabaseClient;
    const from = () => resolveStudioSmsSender(db, s.studioId, listed);
    const today = { ...SHARED, account: { owner: "legacy" } };
    expect(await from()).toEqual(today);
    await open(q);
    expect(await from()).toEqual(today);
    await q(inner(DOWN));
    expect(await from()).toEqual(today);
    expect(asked.filter((fn) => /shared_text/.test(fn)), "no limit, count or rule of 0663 is asked for it").toEqual([]);
    expect(await resolveStudioSmsSender(db, s.studioId, LISTED_ELSEWHERE), "and without 0663 nobody else texts").toEqual(NO_SENDER);
    await q(inner(UP));
  }));

  it("an own number takes over with the next text: until its approval the shared number, then only the own one", () => onReleaseDay(async (q) => {
    await open(q);
    const s = await make(q);
    await plan(q, s);
    expect(await state(q, s)).toBe("on");
    await ownNumber(q, s, "+18335550163", "awaiting_verification");
    expect(await state(q, s), "no gap while a carrier looks at it").toBe("on");
    expect(await reserve(q, s)).toMatchObject({ decision: "open" });
    await asReplica(q, async () => {
      await q("update public.studio_sms_senders set status = 'active', carrier_verified_at = now() where studio_id = $1", [s.studioId]);
      await q(
        `insert into public.studio_sms_sender_registrations (studio_id, sender_id, phone_number, kind, status)
           select studio_id, id, phone_number, 'toll_free_verification', 'approved' from public.studio_sms_senders where studio_id = $1`, [s.studioId]);
    });
    expect((await q("select phone_number from public.resolve_approved_studio_sms_sender($1)", [s.studioId])).rows).toEqual([{ phone_number: "+18335550163" }]);
    expect(await state(q, s)).toBe("own_number");
    expect(await reserve(q, s), "a text that was on its way from the shared number is held, so nobody gets two").toMatchObject({ decision: "not_on" });
    expect(await parts(q, s)).toBe(1);
  }));
});

describe("0663: limits", () => {
  it("each studio by itself: the day's parts, the alert before the stop, and the other studio goes on", () => onReleaseDay(async (q) => {
    await open(q);
    const [a, b] = [await make(q), await make(q)];
    for (const s of [a, b]) await plan(q, s);
    const limits = (await q("select studio_day_parts, day_alert_percent from public.texting_limit_settings")).rows[0] as { studio_day_parts: number; day_alert_percent: number };
    const nearly = Math.ceil((limits.studio_day_parts * limits.day_alert_percent) / 100);
    expect(await reserve(q, a, nearly - 1)).toMatchObject({ decision: "open", reached: [] });
    expect(await reserve(q, a, 1)).toMatchObject({ decision: "open", reached: ["studio_day_alert"] });
    expect(await reserve(q, a, limits.studio_day_parts - nearly)).toMatchObject({ decision: "open" });
    expect(await reserve(q, a, 1)).toMatchObject({ decision: "studio_day", reached: expect.arrayContaining(["studio_day_stop"]) });
    expect(await parts(q, a), "a held text is not counted").toBe(limits.studio_day_parts);
    expect(await reserve(q, b)).toMatchObject({ decision: "open" });
    await expect(q("select * from public.reserve_shared_texts($1, 0)", [a.studioId])).rejects.toMatchObject({ code: "22023" });
  }));

  it("a studio's month and the month of all studios together stop as well", () => onReleaseDay(async (q) => {
    await open(q);
    const [a, b] = [await make(q), await make(q)];
    for (const s of [a, b]) await plan(q, s);
    const used = (s: Studio, n: number) => q("insert into public.studio_shared_texting_days (studio_id, day, parts) values ($1, date_trunc('month', now() at time zone 'UTC')::date, $2) on conflict (studio_id, day) do update set parts = excluded.parts", [s.studioId, n]);
    const cost = (await q("select part_price_usd::float as part, studio_month_stop_usd::float as studio, all_month_stop_usd::float as every from public.texting_limit_settings")).rows[0] as { part: number; studio: number; every: number };
    await q("update public.texting_limit_settings set studio_day_parts = 1000000");
    await used(a, Math.ceil(cost.studio / cost.part) + 1);
    expect(await reserve(q, a)).toMatchObject({ decision: "studio_month" });
    expect(await reserve(q, b)).toMatchObject({ decision: "open" });
    await used(a, Math.ceil(cost.every / cost.part) + 1);
    expect(await reserve(q, b), "the total holds everyone").toMatchObject({ decision: "all_month" });
  }));

  it("Admin reads the switch, the number of studios, their use and the texts that failed", () => onReleaseDay(async (q) => {
    await open(q);
    const s = await make(q);
    await plan(q, s);
    await reserve(q, s, 3);
    const read = (await q("select public.shared_texting_overview() as o")).rows[0]!.o as { is_open: boolean; studios_if_open: number; studios: Array<Record<string, unknown>>; failed_this_month: Record<string, number> };
    expect(read).toMatchObject({ is_open: true, studios_if_open: await count(q) });
    expect(read.studios.find((row) => row.studio_id === s.studioId)).toMatchObject({ state: "on", turned_on_at: null, parts_today: 3, parts_month: 3 });
    expect(read.failed_this_month[s.studioId]).toBeUndefined();
  }));
});

describe("0663: who may use it, and the way back", () => {
  it("no browser role reads a table or runs a command, and the service role runs only the six commands", async () => {
    for (const role of ["anon", "authenticated", "service_role"] as const) {
      for (const table of TABLES) await expect(asRole(role, (q) => q(`select * from public.${table}`)), `${role} ${table}`).rejects.toThrow(/permission denied/);
    }
    const rights = (await adminQuery(
      `select p.proname as name, has_function_privilege('anon', p.oid, 'execute') as anon, has_function_privilege('authenticated', p.oid, 'execute') as member, has_function_privilege('service_role', p.oid, 'execute') as service
         from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = any($1) order by p.proname`, [[...FOR_SERVICE, ...FOR_NOBODY]])).rows;
    expect(rights).toEqual([...FOR_SERVICE, ...FOR_NOBODY].sort().map((name) => ({ name, anon: false, member: false, service: FOR_SERVICE.includes(name) })));
  });

  it("goes back and in again, and is refused once an owner agreed or a text was counted", () => onReleaseDay(async (q) => {
    await q("savepoint clean");
    await q(inner(DOWN));
    expect((await q("select count(*)::int as n from pg_proc where pronamespace = 'public'::regnamespace and proname = any($1)", [[...FOR_SERVICE, ...FOR_NOBODY]])).rows[0]!.n).toBe(0);
    await q(inner(UP));
    await q("rollback to savepoint clean");
    await open(q);
    const s = await make(q, { before: true });
    await plan(q, s);
    expect(await press(q, s)).toBe("turned_on");
    await expect(q(inner(DOWN))).rejects.toThrow(/0663 way back/);
  }));
});
