import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { enrollCanadianTexting, readCanadianEnrollment } from "@/lib/sms/canadian-enrollment";
import { CANADIAN_ENROLLMENT, CANADIAN_OPENING } from "@/lib/sms/canadian-enrollment-copy";
import { ACCEPTED_PLAN_SQL, OPEN_CANADA_SQL, TURN_ON_SQL } from "@/tests/fixtures/shared-texting-sql";
import { adminQuery, asRole, closePool, type UserQuery } from "./helpers/harness";
import { inRolledBackTx, rpcOver } from "./helpers/deploy-first";

vi.unmock("@/lib/sms/studio-allowlist");

const UP = readFileSync("supabase/migrations/0733_canadian_enrollment.sql", "utf8");
const DOWN = readFileSync("supabase/rollbacks/0733_canadian_enrollment.down.sql", "utf8");
const inner = (sql: string) => sql.replace(/^begin;$/m, "").replace(/^commit;$/m, "");
const words = [...CANADIAN_ENROLLMENT.lines, CANADIAN_ENROLLMENT.agreement].join(" ");
type Studio = { id: string; user: string };
type Mode = "controlled" | "general";
const operator = randomUUID();
const over = (q: UserQuery) => rpcOver(q) as unknown as SupabaseClient;

afterAll(closePool);
beforeEach(() => {
  vi.stubEnv("HONE_SMS_STUDIO_ALLOWLIST", "");
});
afterEach(() => vi.unstubAllEnvs());

function isolated(run: (q: UserQuery) => Promise<void>) {
  return inRolledBackTx(async (q) => {
    await q("update public.shared_texting_switch set is_open = false, first_opened_at = null, changed_by = null, changed_at = null");
    await q("delete from public.studios_made_before where moment = 'canada_opening'");
    expect((await q("select enrollment_mode from public.shared_texting_switch")).rows).toEqual([{ enrollment_mode: "legacy" }]);
    await run(q);
  });
}

async function make(q: UserQuery, country: "CA" | "US" | null = "CA", funded = true): Promise<Studio> {
  const id = randomUUID();
  const user = randomUUID();
  const email = "owner-" + user + "@harness.local";
  await q("insert into auth.users (id, email) values ($1, $2)", [user, email]);
  await q(`insert into public.studios (id, name, owner_email, send_confirmation_sms, send_24h_sms_reminders,
      send_2h_sms_reminders, send_waitlist_invitation_sms) values ($1, 'Enrollment fixture', $2, false, false, false, false)`, [id, email]);
  await q(`insert into public.practitioners (id, studio_id, user_id, display_name, email, role, active)
      values ($1, $2, $3, 'Owner', $4, 'owner', true)`, [randomUUID(), id, user, email]);
  if (country) {
    const set = await q(`select out_result from public.set_studio_payment_jurisdiction(
      $1, $2, $3, 'fixture:db-harness', 'Synthetic verified onboarding pair', false, $4)`,
    [id, country, country === "CA" ? "cad" : "usd", "fixture:" + id]);
    expect(set.rows).toEqual([{ out_result: "initialized" }]);
  }
  if (funded) await q(ACCEPTED_PLAN_SQL, [id]);
  return { id, user };
}

const revision = async (q: UserQuery) =>
  (await q("select enrollment_revision from public.shared_texting_switch")).rows[0]!.enrollment_revision as string;
const count = async (q: UserQuery) => (await q("select public.shared_texting_count_if(true) as n")).rows[0]!.n as number;
const open = async (q: UserQuery) => expect((await q(OPEN_CANADA_SQL)).rows).toEqual([{ result: "opened" }]);
const state = async (q: UserQuery, s: Studio) =>
  (await q("select state from public.shared_texting_state($1)", [s.id])).rows[0]!.state as string;
const pause = (q: UserQuery, s: Studio, on: boolean) =>
  q("select public.set_studio_sms_pause($1, $2, 'hone-ops:test', 'Testing enrollment')", [s.id, on]);
const reserve = async (q: UserQuery, s: Studio, parts = 1) =>
  (await q("select decision from public.reserve_shared_texts($1, $2)", [s.id, parts])).rows[0]!.decision as string;
const ids = (studios: Studio[]) => studios.map((s) => s.id);
const flags = async (q: UserQuery, studios: Studio[]) =>
  (await q(`select id, send_confirmation_sms as confirmation, send_24h_sms_reminders as day,
       send_2h_sms_reminders as hours, send_waitlist_invitation_sms as waitlist
       from public.studios where id = any($1::uuid[]) order by id`, [ids(studios)])).rows;
const off = { confirmation: false, day: false, hours: false, waitlist: false };
const records = async (q: UserQuery, studios: Studio[]) =>
  (await q(`select studio_id, agreed_by, version, words from public.studio_shared_texting_agreements
     where studio_id = any($1::uuid[]) order by studio_id`, [ids(studios)])).rows;

async function configure(q: UserQuery, mode: Mode, studios: Studio[], expected?: string) {
  const args = [mode, ids(studios), expected ?? await revision(q), operator];
  return (await q("select public.configure_canadian_enrollment($1, $2::uuid[], $3, $4) as next", args)).rows[0]!.next as string | null;
}

async function configureAndVerify(q: UserQuery, mode: Mode, studios: Studio[] = []) {
  const before = await revision(q);
  const next = await configure(q, mode, studios, before);
  expect(next).not.toBe(before);
  expect(next).toBe(await revision(q));
  expect((await q("select enrollment_mode, enrollment_changed_by from public.shared_texting_switch")).rows)
    .toEqual([{ enrollment_mode: mode, enrollment_changed_by: operator }]);
}

async function enroll(q: UserQuery, s: Studio, expected?: string, user = s.user) {
  const { confirmation, day, hours, waitlist } = (await flags(q, [s]))[0]!;
  return enrollCanadianTexting(over(q), {
    settings: { confirmation, day, hours, waitlist },
    studioId: s.id, ownerUserId: user, revision: expected ?? await revision(q), version: CANADIAN_ENROLLMENT.version,
  });
}

describe("0733 Canadian shared sender enrollment", () => {
  it.each(["legacy", "controlled", "general"] as const)("checks all fresh choices under lock in %s mode", mode => isolated(async q => {
    const s = await make(q);
    const other = await make(q);
    if (mode !== "legacy") await configureAndVerify(q, "controlled", [s, other]);
    if (mode === "general") await configureAndVerify(q, "general");
    await open(q);
    const stamp = await revision(q);
    const terms = mode === "legacy" ? CANADIAN_OPENING : CANADIAN_ENROLLMENT;
    const commit = (settings: typeof off, version: string = terms.version, actor = s.user, rev = stamp) =>
      enrollCanadianTexting(over(q), { studioId: s.id, ownerUserId: actor, settings, version, revision: rev });
    expect(await commit(off, mode === "legacy" ? CANADIAN_ENROLLMENT.version : CANADIAN_OPENING.version)).toBe("not_open");
    expect(await commit(off, terms.version, other.user)).toBe("not_owner");
    expect(await commit(off, terms.version, s.user, randomUUID())).toBe("changed");
    for (const key of ["confirmation", "day", "hours", "waitlist"]) {
      expect(await commit({ ...off, [key]: true })).toBe("changed");
    }
    await q("update public.studios set send_2h_sms_reminders = true where id = $1", [s.id]);
    expect(await commit(off)).toBe("changed");
    expect(await records(q, [s, other])).toEqual([]);
    const current = { ...off, hours: true };
    expect(await flags(q, [s])).toEqual([{ id: s.id, ...current }]);
    expect(await commit(current)).toBe("turned_on");
    expect(await commit(current)).toBe("on");
    expect(await flags(q, [s])).toEqual([{ id: s.id, ...current,
      confirmation: mode === "legacy", day: mode === "legacy" }]);
    expect(await flags(q, [other])).toEqual([{ id: other.id, ...off }]);
    expect(await records(q, [s, other])).toEqual([{
      studio_id: s.id, agreed_by: s.user, version: terms.version, words: [...terms.lines, terms.agreement].join(" "),
    }]);
  }));

  it("preserves live 0663 authorizations without inventing agreements for an unstarted studio", () => isolated(async (q) => {
    const manual = await make(q);
    const old = await make(q);
    expect(await readCanadianEnrollment(over(q), manual.id)).toEqual({ mode: "legacy", state: "not_open", revision: await revision(q) });
    await open(q);
    expect(await enroll(q, manual)).toBe("not_open");
    expect((await q(TURN_ON_SQL, [manual.id])).rows).toEqual([{ result: "turned_on" }]);
    const automatic = await make(q);
    const unfunded = await make(q, "CA", false);
    expect(await state(q, automatic)).toBe("on");
    expect(await state(q, unfunded)).toBe("no_plan");
    const prior = [manual, automatic, unfunded, old];
    const switches = await flags(q, prior);
    expect(switches).toContainEqual({ ...off, id: automatic.id, confirmation: true, day: true });
    const agreements = await records(q, prior);
    expect(agreements).toEqual([{ studio_id: manual.id, agreed_by: manual.user, version: "shared_texting_agreement_v1", words: "Synthetic fixture" }]);
    await configureAndVerify(q, "controlled");
    expect(await state(q, manual)).toBe("on");
    expect(await state(q, automatic)).toBe("on");
    await q(ACCEPTED_PLAN_SQL, [unfunded.id]);
    expect(await state(q, unfunded)).toBe("not_open");
    expect(await state(q, old)).toBe("not_open");
    const recent = await make(q);
    expect(await flags(q, [recent])).toEqual([{ id: recent.id, ...off }]);
    expect(await state(q, recent)).toBe("not_open");
    expect(await records(q, [...prior, recent])).toEqual(agreements);
    expect(await flags(q, prior)).toEqual(switches);
    await configureAndVerify(q, "general");
    for (const s of [manual, automatic]) expect(await state(q, s)).toBe("on");
    for (const s of [unfunded, old, recent]) expect(await state(q, s)).toBe("off");
  }));

  it("requires a fresh operational decision and a current owner even when switches are already on", () => isolated(async (q) => {
    const s = await make(q);
    const other = await make(q);
    const us = await make(q, "US");
    const unknown = await make(q, null);
    const unfunded = await make(q, "CA", false);
    await q("update public.studios set send_2h_sms_reminders = true, send_waitlist_invitation_sms = true where id = $1", [s.id]);
    const all = [s, other, us, unknown, unfunded];
    const before = await flags(q, all);
    const initial = await revision(q);
    expect(await configure(q, "general", [])).toBeNull();
    for (const invalid of [[s, us], [s, unknown], [s, s]]) expect(await configure(q, "controlled", invalid)).toBeNull();
    expect(await revision(q)).toBe(initial);
    await configureAndVerify(q, "controlled", [s, unfunded]);
    expect(await configure(q, "general", [], initial)).toBeNull();
    expect(await configure(q, "general", [s])).toBeNull();
    expect(await enroll(q, s)).toBe("not_open");
    await open(q);
    const offered = await revision(q);
    expect(await readCanadianEnrollment(over(q), s.id)).toEqual({ mode: "controlled", state: "off", revision: offered });
    expect(await enroll(q, s, offered, other.user)).toBe("not_owner");
    expect(await enroll(q, other)).toBe("not_open");
    expect(await enroll(q, unfunded)).toBe("no_plan");
    expect(await enroll(q, us)).toBe("not_canadian");
    expect(await enroll(q, unknown)).toBe("not_canadian");
    expect((await q(TURN_ON_SQL, [s.id])).rows).toEqual([{ result: "not_open" }]);
    for (const [v, w] of [["shared_texting_agreement_v1", words], [CANADIAN_ENROLLMENT.version, "  "]]) {
      expect((await q("select public.enroll_canadian_texting($1,$2,$3,$4,$5,$6) as r", [s.id, s.user, offered, v, w, off])).rows)
        .toEqual([{ r: "invalid_input" }]);
    }
    await pause(q, s, true);
    expect(await enroll(q, s)).toBe("paused");
    await pause(q, s, false);
    await configureAndVerify(q, "controlled", [other]);
    expect(await enroll(q, s, offered)).toBe("changed");
    expect(await state(q, s)).toBe("not_open");
    await configureAndVerify(q, "controlled", [s]);
    expect(await enroll(q, s, offered)).toBe("changed");
    expect(await records(q, all)).toEqual([]);
    expect(await reserve(q, s)).toBe("not_on");
    const baseline = await count(q);
    expect(await enroll(q, s)).toBe("turned_on");
    expect(await enroll(q, s)).toBe("on");
    expect(await count(q)).toBe(baseline + 1);
    expect(await records(q, all)).toEqual([{ studio_id: s.id, agreed_by: s.user, version: CANADIAN_ENROLLMENT.version, words }]);
    expect(await flags(q, all)).toEqual(before);
    await pause(q, s, true);
    expect(await count(q)).toBe(baseline);
    expect(await reserve(q, s)).toBe("not_on");
    await pause(q, s, false);
    const stale = await revision(q);
    const master = async (expected: number) =>
      (await q("select result from public.set_shared_texting_open(false, $1, 'admin:test')", [expected])).rows[0]!.result;
    expect(await master(baseline)).toBe("count_changed");
    expect(await master(baseline + 1)).toBe("closed");
    expect(await reserve(q, s)).toBe("not_on");
    await open(q);
    expect(await enroll(q, s, stale)).toBe("changed");
    expect(await state(q, s)).toBe("on");
  }));

  it("only selected owners can enroll before general admission, across 50 older and 50 newer studios", () => isolated(async (q) => {
    const studios: Studio[] = [];
    for (let i = 0; i < 50; i++) studios.push(await make(q));
    await configureAndVerify(q, "controlled");
    await open(q);
    const baseline = await count(q);
    for (let i = 0; i < 50; i++) studios.push(await make(q));
    const selected = studios.filter((_, i) => i % 10 === 0);
    const allFlags = await flags(q, studios);
    expect(allFlags).toHaveLength(100);
    for (const row of allFlags) expect(row).toMatchObject(off);
    expect(await records(q, studios)).toHaveLength(0);
    const grouped = async () => (await q(`select r.state, count(*)::int as n
      from unnest($1::uuid[]) selected(id) cross join lateral public.shared_texting_state(selected.id) r
      group by r.state order by r.state`, [ids(studios)])).rows;
    expect(await grouped()).toEqual([{ state: "not_open", n: 100 }]);
    await configureAndVerify(q, "controlled", selected);
    expect(await grouped()).toEqual([{ state: "not_open", n: 90 }, { state: "off", n: 10 }]);
    const pressAll = async () => (await q(`with answers as materialized (
       select public.enroll_canadian_texting(p.studio_id, p.user_id, $2, $3, $4, $5) as answer from public.practitioners p
       where p.studio_id = any($1::uuid[]) and p.role = 'owner' and p.active)
       select answer, count(*)::int as n from answers group by answer order by answer`,
    [ids(studios), await revision(q), CANADIAN_ENROLLMENT.version, words, off])).rows;
    expect(await pressAll()).toEqual([{ answer: "not_open", n: 90 }, { answer: "turned_on", n: 10 }]);
    expect((await records(q, studios)).map((row) => row.studio_id).sort()).toEqual(ids(selected).sort());
    await configureAndVerify(q, "general");
    expect(await grouped()).toEqual([{ state: "off", n: 90 }, { state: "on", n: 10 }]);
    expect(await pressAll()).toEqual([{ answer: "on", n: 10 }, { answer: "turned_on", n: 90 }]);
    expect(await grouped()).toEqual([{ state: "on", n: 100 }]);
    expect(await count(q)).toBe(baseline);
    expect(await flags(q, studios)).toEqual(allFlags);
    await q("update public.studios set send_confirmation_sms = true where id = any($1::uuid[])", [ids(selected)]);
    expect(await count(q)).toBe(baseline + 10);
    await configureAndVerify(q, "controlled");
    expect(await grouped()).toEqual([{ state: "on", n: 100 }]);
    expect(await records(q, studios)).toHaveLength(100);
    expect(await state(q, await make(q))).toBe("not_open");
  }), 30000);

  it("locks the shared monthly total across studios and never counts a declined part", () => isolated(async (q) => {
    const a = await make(q);
    const b = await make(q);
    await configureAndVerify(q, "controlled", [a, b]);
    await open(q);
    for (const s of [a, b]) expect(await enroll(q, s)).toBe("turned_on");
    await q(`update public.texting_limit_settings set part_price_usd = 0.02, studio_day_parts = 3,
      studio_month_alert_usd = 0.01, studio_month_stop_usd = 0.04, all_month_alert_usd = 0.02,
      all_month_stop_usd = 500`);
    await q(`update public.texting_limit_settings set all_month_stop_usd =
      (select coalesce(sum(estimated_usd), 0) + 0.06
         from public.texting_month_estimates(date_trunc('month', now() at time zone 'UTC')::date))`);
    const lockFree = async () => (await adminQuery(
      "select pg_try_advisory_xact_lock(hashtextextended('texting_all_month', 0)) as available",
    )).rows[0]!.available;
    expect(await lockFree()).toBe(true);
    expect(await reserve(q, a, 2)).toBe("open");
    expect(await lockFree()).toBe(false);
    expect(await reserve(q, a)).toBe("studio_month");
    expect(await reserve(q, b)).toBe("open");
    expect(await reserve(q, b)).toBe("all_month");
    expect(await reserve(q, a, 2)).toBe("studio_month");
    await q("update public.texting_limit_settings set all_month_stop_usd = 500, studio_month_stop_usd = 50, studio_day_parts = 2");
    expect(await reserve(q, a)).toBe("studio_day");
    expect((await q("select studio_id, parts from public.studio_shared_texting_days where studio_id = any($1::uuid[])", [[a.id, b.id]])).rows)
      .toEqual(expect.arrayContaining([{ studio_id: a.id, parts: 2 }, { studio_id: b.id, parts: 1 }]));
  }));

  it("keeps the cohort private and the three commands service-only", async () => {
    for (const role of ["anon", "authenticated", "service_role"] as const) {
      await expect(asRole(role, (q) => q("select * from public.canadian_texting_cohort"))).rejects.toThrow(/permission denied/);
    }
    const names = ["canadian_enrollment_state", "configure_canadian_enrollment", "enroll_canadian_texting"];
    expect((await adminQuery(`select proname, has_function_privilege('anon', oid, 'execute') as anon,
      has_function_privilege('authenticated', oid, 'execute') as member,
      has_function_privilege('service_role', oid, 'execute') as service
      from pg_proc where pronamespace = 'public'::regnamespace and proname = any($1) order by proname`, [names])).rows)
      .toEqual(names.map((proname) => ({ proname, anon: false, member: false, service: true })));
    expect((await adminQuery(`select relrowsecurity, relforcerowsecurity from pg_class
      where oid = 'public.canadian_texting_cohort'::regclass`)).rows).toEqual([{ relrowsecurity: true, relforcerowsecurity: true }]);
  });

  it("rolls back before use, preserves 0663, and refuses rollback once managed enrollment starts", () => isolated(async (q) => {
    const s = await make(q);
    await q(inner(DOWN));
    expect(await readCanadianEnrollment(over(q), s.id)).toBeNull();
    await open(q);
    expect((await q(TURN_ON_SQL, [s.id])).rows).toEqual([{ result: "turned_on" }]);
    const before = await records(q, [s]);
    await q(inner(UP));
    expect(await records(q, [s])).toEqual(before);
    expect(await state(q, s)).toBe("on");
    await configureAndVerify(q, "controlled");
    await q("savepoint refuse");
    await expect(q(inner(DOWN))).rejects.toThrow(/0733 enrollment configured/);
    await q("rollback to savepoint refuse");
    expect(await records(q, [s])).toEqual(before);
    expect(await state(q, s)).toBe("on");
  }));
});
