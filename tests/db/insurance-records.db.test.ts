import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { visitStatus, type VisitFact } from "@/lib/insurance/status";
import { adminQuery, adminTx, asRole, asUser, closePool } from "./helpers/harness";

type Studio = { id: string; owner: string; ownerUser: string; dov: string; dovUser: string; client: string; other: string; service: string; payer: string };
const studios: string[] = [];
const DAY = 86_400_000;
const today = new Date(Date.now() - 5 * 3_600_000).toISOString().slice(0, 10);
const on = (n: number) => new Date(Date.parse(`${today}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

async function user() {
  const id = randomUUID();
  await adminQuery(`insert into auth.users (id, email) values ($1, $2)`, [id, `${id}@harness.local`]);
  return id;
}
async function raw(sql: string, params: unknown[] = []) {
  const { Pool } = await import("pg");
  const { resolveLocalDbUrl } = await import("./helpers/harness");
  const pool = new Pool({ connectionString: resolveLocalDbUrl(), max: 1 });
  try { await pool.query("set session_replication_role = replica"); return await pool.query(sql, params); } finally { await pool.end(); }
}
const save = async (u: string, s: { id: string }, kind: string, id: string, revision: number | null, data: object) =>
  (await asUser(u, (q) => q(`select * from public.insurance_save($1,$2,$3,$4,$5::jsonb)`, [s.id, kind, id, revision, JSON.stringify(data)]))).rows[0] as { result: string; id: string; revision: number };
const settings = (s: Studio, x: object = {}, revision: number | null = null) => save(s.ownerUser, s, "settings", s.id, revision, { enabled: true, check_every_days: 30, ...x });
async function studio(open = true): Promise<Studio> {
  const id = (await adminQuery(`insert into public.studios (name, slug, owner_email, timezone) values ('Synthetic', $1, 'owner@harness.local', 'America/Toronto') returning id`, [`syn-${randomUUID()}`])).rows[0].id as string;
  studios.push(id);
  const person = async (name: string, role: string) => { const u = await user(); return [(await adminQuery(`insert into public.practitioners (studio_id, user_id, display_name, email, role) values ($1,$2,$3,$4,$5) returning id`, [id, u, name, `${u}@harness.local`, role])).rows[0].id as string, u] as const; };
  const [owner, ownerUser] = await person("Ada", "owner");
  const [dov, dovUser] = await person("Dov", "practitioner");
  const client = async (n: string) => (await adminQuery(`insert into public.clients (studio_id, name) values ($1, $2) returning id`, [id, n])).rows[0].id as string;
  const s: Studio = { id, owner, ownerUser, dov, dovUser, client: await client("Synthetic Client"), other: await client("Other Client"), payer: randomUUID(),
    service: (await adminQuery(`insert into public.services (studio_id, name, price_cents, modality) values ($1, 'Electrolysis 60', 20000, 'electrolysis') returning id`, [id])).rows[0].id };
  await raw(`insert into public.studio_payment_jurisdictions (studio_id, payment_country, payment_currency, source, verification_reference) values ($1,'US','usd','operator','synthetic')`, [id]);
  if (open) {
    await adminQuery(`update public.platform_rollouts set mode = 'pilot' where key = 'insurance' and mode = 'off'`);
    await adminQuery(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ('insurance', $1) on conflict do nothing`, [id]);
    expect((await settings(s)).result).toBe("saved");
    expect((await save(s.ownerUser, s, "payer", s.payer, null, { name: "Fictional Health" })).result).toBe("saved");
  }
  return s;
}
let hour = 0;
async function visit(s: Studio, day: string, status = "confirmed", minutes: number | null = null, client = s.client) {
  const at = `${day} ${String(8 + 2 * (hour++ % 6)).padStart(2, "0")}:00-05`;
  const id = (await adminQuery(`insert into public.appointments (studio_id, client_id, practitioner_id, service_id, starts_at, ends_at, status, duration_minutes) values ($1,$2,$3,$4,$5::timestamptz,$5::timestamptz + interval '60 minutes',$6,60) returning id`, [s.id, client, s.owner, s.service, at, status])).rows[0].id as string;
  if (minutes !== null) {
    const se = (await adminQuery(`insert into public.sessions (studio_id, client_id, practitioner_id, performed_by_practitioner_id, modality, appointment_id) values ($1,$2,$3,$3,'electrolysis',$4) returning id`, [s.id, client, s.owner, id])).rows[0].id;
    await adminQuery(`insert into public.session_blocks (studio_id, session_id, sort_order, minutes_performed) values ($1,$2,1,$3)`, [s.id, se, minutes]);
  }
  return id;
}
const aCase = async (s: Studio, x: object = {}, client = s.client) => { const id = randomUUID(); const r = await save(s.ownerUser, s, "case", id, null, { client_id: client, payer_id: s.payer, starts_on: on(-60), details: { member_id: "M1" }, ...x }); expect(r.result).toBe("saved"); return id; };
const anApproval = async (s: Studio, caseId: string, x: object = {}) => { const id = randomUUID(); expect((await save(s.ownerUser, s, "authorization", id, null, { case_id: caseId, approved: 3, ...x })).result).toBe("saved"); return id; };
const facts = async (s: Studio, visitId?: string, u = s.ownerUser): Promise<VisitFact[]> => (await asUser(u, (q) => q(`select public.insurance_visit_facts($1,$2,$3,null,$4) as f`, [s.id, on(-400), on(400), visitId ?? null]))).rows[0].f as VisitFact[];
const setVisit = async (s: Studio, v: string, revision: number | null, data: object, u = s.ownerUser) => (await asUser(u, (q) => q(`select * from public.insurance_set_visit($1,$2,$3,$4::jsonb)`, [s.id, v, revision, JSON.stringify(data)]))).rows[0] as { result: string; revision: number };
const check = async (s: Studio, caseId: string, x: object, request = randomUUID(), u = s.ownerUser) => (await asUser(u, (q) => q(`select * from public.insurance_record_check($1,$2,$3,$4::jsonb)`, [s.id, caseId, request, JSON.stringify(x)]))).rows[0] as { result: string; id: string };

let s: Studio, foreign: Studio;
beforeAll(async () => { s = await studio(); foreign = await studio(); }, 60_000);
afterAll(async () => { for (const id of studios) await raw(`delete from public.studios where id = $1`, [id]).catch(() => undefined); await closePool(); });

describe("0670: off until the owner turns it on", () => {
  it("needs the rollout, the owner and a known currency", async () => {
    const shut = await studio(false);
    expect((await settings(shut)).result).toBe("not_available");
    await adminQuery(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ('insurance', $1)`, [shut.id]);
    expect((await save(shut.dovUser, shut, "settings", shut.id, null, { enabled: true })).result).toBe("not_authorized");
    await raw(`delete from public.studio_payment_jurisdictions where studio_id = $1`, [shut.id]);
    expect((await settings(shut)).result).toBe("currency_missing");
    expect((await settings(shut, { enabled: false })).result).toBe("saved");
    expect((await save(shut.ownerUser, shut, "payer", randomUUID(), null, { name: "X" })).result).toBe("not_authorized");
  });
  it("hides every record while it is off, and brings them back", async () => {
    const x = await studio(); const c = await aCase(x); const v = await visit(x, on(2));
    expect(await facts(x, v)).toHaveLength(1);
    expect((await settings(x, { enabled: false }, 1)).result).toBe("saved");
    expect(await facts(x, v)).toHaveLength(0);
    expect((await asUser(x.ownerUser, (q) => q(`select id from public.insurance_cases where id = $1`, [c]))).rows).toHaveLength(0);
    expect((await settings(x, {}, 2)).result).toBe("saved");
    expect(await facts(x, v)).toHaveLength(1);
  });
});

describe("0670: who can see and change it", () => {
  const TABLES = ["insurance_settings", "insurance_practitioners", "insurance_payers", "insurance_cases", "insurance_authorizations", "insurance_checks", "insurance_documents", "insurance_visits", "insurance_history"];
  it("another studio's owner, a colleague without access and a stranger read nothing, and nobody writes directly", async () => {
    const c = await aCase(s); await check(s, c, { result: "verified", details: { source: "Phone" } });
    const stranger = await user();
    for (const t of TABLES) {
      for (const u of [foreign.ownerUser, s.dovUser, stranger]) expect((await asUser(u, (q) => q(`select 1 from public.${t} where studio_id = $1`, [s.id]))).rows, `${t}`).toHaveLength(0);
      await expect(asRole("anon", (q) => q(`select 1 from public.${t}`))).rejects.toThrow(/permission denied/);
      await expect(asUser(s.ownerUser, (q) => q(`delete from public.${t} where studio_id = $1`, [s.id]))).rejects.toThrow(/permission denied/);
    }
    expect((await save(s.dovUser, s, "case", randomUUID(), null, { client_id: s.client, payer_id: s.payer })).result).toBe("not_authorized");
    expect((await save(foreign.ownerUser, s, "payer", randomUUID(), null, { name: "Y" })).result).toBe("not_authorized");
    expect((await check(s, c, { result: "verified", details: { source: "Phone" } }, randomUUID(), foreign.ownerUser)).result).toBe("not_authorized");
  });
  it("lets practitioners work on client insurance only when the owner allows it, and stops at once when they leave", async () => {
    const x = await studio();
    expect((await settings(x, { practitioner_access: true }, 1)).result).toBe("saved");
    expect((await save(x.dovUser, x, "case", randomUUID(), null, { client_id: x.client, payer_id: x.payer })).result).toBe("saved");
    expect((await save(x.dovUser, x, "payer", randomUUID(), null, { name: "Z" })).result).toBe("not_authorized");
    for (const t of ["insurance_settings", "insurance_practitioners", "insurance_history"]) expect((await asUser(x.dovUser, (q) => q(`select 1 from public.${t}`))).rows).toHaveLength(0);
    await adminQuery(`update public.practitioners set active = false where id = $1`, [x.dov]);
    expect((await asUser(x.dovUser, (q) => q(`select 1 from public.insurance_cases`))).rows).toHaveLength(0);
    expect(await facts(x, undefined, x.dovUser)).toHaveLength(0);
  });
  it("never links one studio's or client's records to another's", async () => {
    const theirs = await aCase(foreign), mine = await aCase(s, {}, s.other);
    expect((await save(s.ownerUser, s, "case", randomUUID(), null, { client_id: s.client, payer_id: foreign.payer })).result).toBe("not_found");
    expect((await save(s.ownerUser, s, "authorization", randomUUID(), null, { case_id: theirs })).result).toBe("not_found");
    const v = await visit(s, on(3));
    expect((await setVisit(s, v, null, { coverage: "insurance", case_id: mine })).result).toBe("not_found");
    expect((await setVisit(s, v, null, { coverage: "insurance", case_id: theirs })).result).toBe("not_found");
  });
});

describe("0670: saving", () => {
  it("refuses an older version, repeats safely and keeps every version", async () => {
    const id = await aCase(s, { copay_minor: 3000 });
    const same = { client_id: s.client, payer_id: s.payer, starts_on: on(-60), details: { member_id: "M1" }, copay_minor: 3000 };
    expect(await save(s.ownerUser, s, "case", id, null, same)).toMatchObject({ result: "saved", revision: 1 });
    expect((await save(s.ownerUser, s, "case", id, 1, { payer_id: s.payer, copay_minor: 4000, details: { member_id: "M2" } })).revision).toBe(2);
    expect((await save(s.ownerUser, s, "case", id, 1, { payer_id: s.payer, copay_minor: 5000 })).result).toBe("changed");
    const h = (await asUser(s.ownerUser, (q) => q(`select revision, snapshot->>'copay_minor' as copay, actor_id from public.insurance_history where subject_id = $1 order by id`, [id]))).rows;
    expect((await save(s.ownerUser, s, "case", id, null, same)).result).toBe("changed");
    expect(h).toEqual([{ revision: 1, copay: "3000", actor_id: s.owner }, { revision: 2, copay: "4000", actor_id: s.owner }]);
    await expect(adminQuery(`update public.insurance_history set action = 'opened' where subject_id = $1`, [id])).rejects.toThrow(/history/);
  });
  it("keeps a correction sent again after a lost answer", async () => {
    const id = await aCase(s);
    expect(await save(s.ownerUser, s, "case", id, null, { client_id: s.client, payer_id: s.payer, starts_on: on(-60), details: { member_id: "M9" } })).toMatchObject({ result: "saved", revision: 2 });
    const r = randomUUID(), said = { result: "verified", details: { source: "Phone" }, checked_at: new Date(Date.now() - 60_000).toISOString() };
    const a = await check(s, id, said, r), b = await check(s, id, { ...said, result: "inactive" }, r);
    expect(b.result).toBe("saved"); expect(b.id).not.toBe(a.id);
    const v = await visit(s, on(1)); await setVisit(s, v, null, { coverage: "insurance", case_id: id });
    expect((await facts(s, v))[0].check?.result).toBe("inactive");
  });
  it("writes one line of history for each real change, and none for a proposal that was not stored", async () => {
    const x = await studio(); await aCase(x); const v = await visit(x, on(-3), "completed", 60);
    const c2 = await aCase(x, { rank: "secondary" }); await aCase(x, { rank: "secondary" }); await anApproval(x, c2);
    expect((await settings(x, {}, 1)).revision).toBe(1);
    expect((await settings(x, { check_every_days: 10 }, 1)).revision).toBe(2);
    const lines = async (subject: string, id: string) => (await asUser(x.ownerUser, (q) => q(`select action, revision from public.insurance_history where subject = $1 and subject_id = $2 order by id`, [subject, id]))).rows;
    expect(await lines("insurance_visits", v)).toEqual([{ action: "added", revision: 1 }]);
    expect(await lines("insurance_settings", x.id)).toEqual([{ action: "added", revision: 1 }, { action: "changed", revision: 2 }]);
  });
  it("lets a mistaken replacement be archived and made again, and keeps an amount in the currency it was written in", async () => {
    const x = await studio(); const first = await aCase(x, { copay_minor: 3000 });
    const replace = async (id: string) => (await save(x.ownerUser, x, "case", id, null, { client_id: x.client, payer_id: x.payer, starts_on: on(-5), replaces_id: first, details: { member_id: "N" } })).result;
    const wrong = randomUUID();
    expect(await replace(wrong)).toBe("saved"); expect(await replace(randomUUID())).toBe("invalid");
    expect((await save(x.ownerUser, x, "case", wrong, 1, { payer_id: x.payer, starts_on: on(-5), archived: true })).result).toBe("saved");
    expect(await replace(randomUUID())).toBe("saved");
    await raw(`update public.studio_payment_jurisdictions set payment_country = 'CA', payment_currency = 'cad' where studio_id = $1`, [x.id]);
    expect((await asUser(x.ownerUser, (q) => q(`select amounts_in, copay_minor from public.insurance_cases where id = $1`, [first]))).rows).toEqual([{ amounts_in: "usd", copay_minor: 3000 }]);
  });
  it.each([
    ["an unknown detail", { details: { ssn: "1" } }], ["a diagnosis nobody recorded", { diagnoses: [{ code: "L68.0" }] }], ["an end before the start", { starts_on: "2026-05-01", ends_on: "2026-04-01" }],
    ["a part of a cent", { copay_minor: 10.5 }], ["a negative copay", { copay_minor: -1 }], ["a bad date", { starts_on: "soon" }],
  ])("refuses %s", async (_n, x) => {
    expect((await save(s.ownerUser, s, "case", randomUUID(), null, { client_id: s.client, payer_id: s.payer, ...x })).result).toBe("invalid");
  });
  it("records a check once, and only with a source when it says verified", async () => {
    const c = await aCase(s), r = randomUUID();
    expect((await check(s, c, { result: "verified" })).result).toBe("invalid");
    const a = await check(s, c, { result: "verified", details: { source: "Phone line" } }, r), b = await check(s, c, { result: "verified", details: { source: "Phone line" } }, r);
    expect(a.result).toBe("saved"); expect(b.id).toBe(a.id);
    expect((await check(s, c, { result: "unavailable", checked_at: new Date(Date.now() + DAY).toISOString() })).result).toBe("invalid");
  });
});

describe("0670: which insurance a visit used", () => {
  it("scenario G: a finished visit keeps the insurance of its own date when the client's insurance changes", async () => {
    const x = await studio();
    const first = await aCase(x, { starts_on: on(-300) }); const past = await visit(x, on(-20), "completed", 60), later = await visit(x, on(20));
    const second = randomUUID();
    expect((await save(x.ownerUser, x, "case", second, null, { client_id: x.client, payer_id: x.payer, starts_on: on(-5), replaces_id: first, details: { member_id: "NEW" } })).result).toBe("saved");
    expect((await facts(x, past))[0].case?.id).toBe(first);
    expect((await facts(x, later))[0].case?.id).toBe(second);
    expect((await save(x.ownerUser, x, "case", first, 2, { payer_id: x.payer, starts_on: on(-300), ends_on: on(-250), details: { member_id: "M1" } })).result).toBe("saved");
    expect((await facts(x, past))[0].case?.id).toBe(first);
    const kept = (await asUser(x.ownerUser, (q) => q(`select h.snapshot->>'ends_on' as ends_on from public.insurance_visits v join public.insurance_history h on h.subject_id = v.case_id and h.revision = v.case_revision where v.appointment_id = $1`, [past]))).rows;
    expect(kept).toEqual([{ ends_on: null }]);
  });
  it("counts each visit once, frees a cancelled one, follows a moved one and flags the visit past the limit", async () => {
    const x = await studio(); const c = await aCase(x); const a = await anApproval(x, c, { approved: 3, used_before: 1, starts_on: on(-30), ends_on: on(100) });
    await check(x, c, { result: "verified", treatment: "covered", details: { source: "Phone" } });
    const v1 = await visit(x, on(-1), "completed", 60), v2 = await visit(x, on(5)), v3 = await visit(x, on(6));
    const at = async (v: string) => (await facts(x, v))[0];
    expect((await at(v3)).approval).toMatchObject({ id: a, used: 2, booked: 2, before: 3, own: 1 });
    expect(visitStatus({ ...(await at(v3)), approval: { ...(await at(v3)).approval!, letter: true } })).toMatchObject({ word: "Check", why: "The approved visits are used up." });
    expect((await setVisit(x, v1, null, { coverage: "insurance", case_id: c, authorization_id: a })).result).toBe("saved");
    expect((await at(v3)).approval).toMatchObject({ used: 2, booked: 2 });
    await adminQuery(`update public.appointments set status = 'cancelled' where id = $1`, [v2]);
    expect((await at(v3)).approval).toMatchObject({ used: 2, booked: 1, before: 2 });
    await adminQuery(`update public.appointments set starts_at = starts_at + interval '1 day', ends_at = ends_at + interval '1 day' where id = $1`, [v3]);
    expect((await at(v3)).approval).toMatchObject({ used: 2, booked: 1, before: 2 });
    expect((await setVisit(x, v3, null, { coverage: "self_pay" })).result).toBe("saved");
    expect((await at(v1)).approval).toMatchObject({ used: 2, booked: 0 });
  });
  it("never claims visits from before the insurance was recorded, unless a start date says so", async () => {
    const x = await studio(); const old = await visit(x, on(-10), "completed", 60);
    const c = await aCase(x, { starts_on: "" }); await anApproval(x, c, { approved: 10 });
    expect((await facts(x, old))[0].coverage).toBe("none");
    expect((await asUser(x.ownerUser, (q) => q(`select 1 from public.insurance_visits where appointment_id = $1`, [old]))).rows).toHaveLength(0);
    expect((await save(x.ownerUser, x, "case", c, 1, { payer_id: x.payer, starts_on: on(-20), details: { member_id: "M1" } })).result).toBe("saved");
    expect((await facts(x, old))[0].case?.id).toBe(c);
  });
  it("counts finished visits when the approval letter arrives later, and when its dates are corrected", async () => {
    const x = await studio(); const c = await aCase(x);
    const done = [await visit(x, on(-9), "completed", 60), await visit(x, on(-8), "completed", 60), await visit(x, on(-7), "completed", 60)], alone = await visit(x, on(-6), "completed", 60);
    expect((await setVisit(x, alone, null, { coverage: "insurance", case_id: c })).result).toBe("saved");
    const a = await anApproval(x, c, { approved: 10, starts_on: on(-8) });
    expect((await facts(x, done[1]))[0].approval).toMatchObject({ id: a, used: 2 });
    expect((await facts(x, done[0]))[0].approval).toBeNull();
    expect((await facts(x, alone))[0].approval).toBeNull();
    expect((await save(x.ownerUser, x, "authorization", a, 1, { approved: 10, starts_on: on(-9) })).result).toBe("saved");
    expect((await facts(x, done[0]))[0].approval).toMatchObject({ id: a, used: 3 });
    expect((await save(x.ownerUser, x, "authorization", a, 2, { approved: 10, starts_on: on(-7) })).result).toBe("saved");
    expect((await facts(x, done[2]))[0].approval).toMatchObject({ id: a, used: 1 });
  });
  it("moves visits finished since the new cover began to it, but not one somebody chose for", async () => {
    const x = await studio(); const first = await aCase(x);
    const before = await visit(x, on(-20), "completed", 60), since = await visit(x, on(-2), "completed", 60), said = await visit(x, on(-3), "completed", 60);
    await aCase(x, { rank: "secondary", starts_on: on(-60) });
    expect((await setVisit(x, said, 1, { coverage: "insurance", case_id: first })).result).toBe("saved");
    const second = randomUUID();
    expect((await save(x.ownerUser, x, "case", second, null, { client_id: x.client, payer_id: x.payer, starts_on: on(-5), replaces_id: first, details: { member_id: "NEW" } })).result).toBe("saved");
    expect([(await facts(x, before))[0].case?.id, (await facts(x, since))[0].case?.id, (await facts(x, said))[0].case?.id]).toEqual([first, second, first]);
  });
  it("judges a finished visit by the answer of its day", async () => {
    const x = await studio(); const c = await aCase(x); const v = await visit(x, on(-20), "completed", 60), next = await visit(x, on(2));
    const at = (n: number) => new Date(Date.now() + n * DAY).toISOString();
    await check(x, c, { result: "verified", treatment: "covered", details: { source: "Phone" }, checked_at: at(-25) });
    await check(x, c, { result: "inactive", checked_at: at(-1) });
    expect(visitStatus((await facts(x, v))[0]).word).toBe("Verified");
    expect(visitStatus((await facts(x, next))[0]).word).toBe("Check");
  });
  it("follows a visit moved twice, and one linked to the client's own record later", async () => {
    const x = await studio(); await aCase(x); const [a, b, c] = [await visit(x, on(4)), await visit(x, on(5)), await visit(x, on(6))];
    await raw(`update public.appointments set rescheduled_from_appointment_id = $1 where id = $2`, [a, b]);
    await raw(`update public.appointments set rescheduled_from_appointment_id = $1 where id = $2`, [b, c]);
    expect((await setVisit(x, a, null, { coverage: "self_pay" })).result).toBe("saved");
    expect((await facts(x, c))[0].coverage).toBe("self_pay");
    const theirs = await aCase(x, {}, x.other);
    await raw(`update public.appointments set client_id = $1 where id = $2`, [x.other, a]);
    expect((await setVisit(x, a, null, { coverage: "insurance", case_id: theirs })).result).toBe("saved");
    expect((await facts(x, a))[0].case?.id).toBe(theirs);
  });
  it("counts charted minutes for an approval in minutes", async () => {
    const x = await studio(); const c = await aCase(x); await anApproval(x, c, { unit: "minutes", approved: 600, starts_on: on(-30) });
    const v = await visit(x, on(-2), "completed", 45); await visit(x, on(2));
    expect((await facts(x, v))[0].approval).toMatchObject({ used: 45, booked: 60 });
    const y = await studio(); await anApproval(y, await aCase(y), { unit: "units", approved: 20, starts_on: on(-30) }); const u = await visit(y, on(-2), "completed", 45);
    expect((await facts(y, u))[0].approval).toMatchObject({ used: 0, own: null });
  });
  it("refuses an older version of the visit's insurance, and says self-pay only when someone chose it", async () => {
    const x = await studio(); const c = await aCase(x); const v = await visit(x, on(4)), none = await visit(x, on(4), "confirmed", null, x.other);
    expect(await facts(x, none)).toHaveLength(0);
    expect((await setVisit(x, v, null, { coverage: "self_pay" })).revision).toBe(1);
    expect(visitStatus((await facts(x, v))[0]).word).toBe("Self-pay");
    const moved = await visit(x, on(9));
    await raw(`update public.appointments set rescheduled_from_appointment_id = $1 where id = $2`, [v, moved]);
    expect((await facts(x, moved))[0]).toMatchObject({ coverage: "self_pay", revision: null });
    expect((await setVisit(x, v, null, { coverage: "insurance", case_id: c })).result).toBe("changed");
    expect((await setVisit(x, v, 1, { coverage: "insurance", case_id: c })).revision).toBe(2);
  });
});

describe("0670: private files", () => {
  // The storage calls a browser could make with its own sign-in. Every one is refused or finds nothing, whoever asks and whatever the state.
  const put = (u: string, path: string) => asUser(u, (q) => q(`insert into storage.objects (bucket_id, name) values ('insurance-documents', $1) returning id`, [path]));
  const see = async (u: string, path: string) => (await asUser(u, (q) => q(`select 1 from storage.objects where bucket_id = 'insurance-documents' and name = $1`, [path]))).rows.length;
  it("never lets a signed-in person read or write the file directly, notes each opening, and refuses once removed", async () => {
    const s = await studio();
    expect((await settings(s, { practitioner_access: true }, 1)).result).toBe("saved");
    const c = await aCase(s), id = randomUUID(), path = `${s.id}/${id}`;
    const start = async (u: string, x: object = {}) => (await asUser(u, (q) => q(`select * from public.insurance_document_start($1,$2,$3::jsonb)`, [s.id, id, JSON.stringify({ client_id: s.client, case_id: c, kind: "approval", file_name: "letter.pdf", media_type: "application/pdf", size_bytes: 1000, ...x })]))).rows[0].result as string;
    await expect(put(s.ownerUser, path)).rejects.toThrow(/row-level security/);
    expect(await start(foreign.ownerUser)).toBe("not_authorized");
    expect(await start(s.ownerUser, { media_type: "text/html" })).toBe("invalid");
    expect(await start(s.ownerUser, { size_bytes: 20_000_000 })).toBe("invalid");
    const letter = await anApproval(foreign, await aCase(foreign));
    expect(await start(s.ownerUser, { case_id: "", authorization_id: letter })).toBe("invalid");
    expect(await start(s.ownerUser, { authorization_id: letter })).toBe("invalid");
    expect(await start(s.ownerUser, { kind: "card" })).toBe("started");
    expect(await start(s.ownerUser)).toBe("started");
    expect((await adminQuery(`select kind from public.insurance_documents where id = $1`, [id])).rows[0].kind).toBe("approval");
    for (const u of [foreign.ownerUser, s.ownerUser, s.dovUser]) await expect(put(u, path)).rejects.toThrow(/row-level security/);
    await adminQuery(`insert into storage.objects (bucket_id, name) values ('insurance-documents', $1)`, [path]);
    expect(await see(s.ownerUser, path)).toBe(0);
    await expect(asUser(s.ownerUser, (q) => q(`select public.insurance_document_ready($1,$2,'application/pdf',10,$3)`, [s.id, id, "a".repeat(64)]))).rejects.toThrow(/permission denied/);
    expect((await adminQuery(`select public.insurance_document_ready($1,$2,'application/pdf',10,$3) as r`, [s.id, id, "a".repeat(64)])).rows[0].r).toBe("saved");
    for (const u of [s.ownerUser, s.dovUser, foreign.ownerUser]) expect(await see(u, path)).toBe(0);
    const note = async (u: string) => (await asUser(u, (q) => q(`select public.insurance_note_use($1,'insurance_documents',$2,'opened') as r`, [s.id, id]))).rows[0].r;
    expect(await note(foreign.ownerUser)).toBe("not_authorized"); expect(await note(s.ownerUser)).toBe("saved"); expect(await note(s.dovUser)).toBe("saved");
    expect((await asUser(s.ownerUser, (q) => q(`select actor_id, client_id from public.insurance_history where subject_id = $1 and action = 'opened' order by id`, [id]))).rows).toEqual([s.owner, s.dov].map((actor_id) => ({ actor_id, client_id: s.client })));
    const remove = async (u: string) => (await asUser(u, (q) => q(`select public.insurance_document_remove($1,$2,'Wrong client') as r`, [s.id, id]))).rows[0].r;
    expect(await remove(foreign.ownerUser)).toBe("not_authorized"); expect(await remove(s.ownerUser)).toBe("saved");
    expect(await see(s.ownerUser, path)).toBe(0); for (const u of [s.ownerUser, s.dovUser]) expect(await note(u)).toBe("not_found");
  });
});

describe("0670: undo", () => {
  const inTransaction = (path: string) => readFileSync(path, "utf8").replace(/^(begin|commit);$/gm, "");
  const NOW = `select (select count(*)::int from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'insurance%') as commands,
    (select count(*)::int from pg_tables where schemaname = 'public' and tablename like 'insurance%') as tables,
    (select count(*)::int from pg_policies where policyname like 'insurance%') as policies,
    (select count(*)::int from public.platform_rollouts where key = 'insurance') as rollouts`;
  it("refuses while records exist, removes only insurance when told to, and applies again to the same state", async () => {
    const undone = new Error("undone");
    await expect(adminTx(async (q) => {
      const before = (await q(NOW)).rows[0];
      await q(inTransaction("supabase/rollbacks/0673_insurance_claim_keeps_visit_finished.down.sql"));
      await q(inTransaction("supabase/rollbacks/0672_insurance_open_claims.down.sql"));
      await q("set local hone.insurance_rollback_confirmed = 'yes'");
      await q(inTransaction("supabase/rollbacks/0671_insurance_claims.down.sql"));
      await q("set local hone.insurance_rollback_confirmed = ''");
      await q("savepoint a");
      await expect(q(inTransaction("supabase/rollbacks/0670_insurance_records.down.sql"))).rejects.toThrow(/insurance records exist/);
      await q("rollback to savepoint a");
      await q("set local hone.insurance_rollback_confirmed = 'yes'");
      await q(inTransaction("supabase/rollbacks/0670_insurance_records.down.sql"));
      expect((await q(NOW)).rows[0]).toEqual({ commands: 0, tables: 0, policies: 0, rollouts: 0 });
      await q(inTransaction("supabase/migrations/0670_insurance_records.sql"));
      await q(inTransaction("supabase/migrations/0671_insurance_claims.sql"));
      await q(inTransaction("supabase/migrations/0672_insurance_open_claims.sql"));
      await q(inTransaction("supabase/migrations/0673_insurance_claim_keeps_visit_finished.sql"));
      expect((await q(NOW)).rows[0]).toEqual(before);
      throw undone;
    })).rejects.toBe(undone);
  });
});
