import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { draftStatement, openBook, statementLines, totals, type Source } from "@/lib/commissions/book";
import { ownPart } from "@/lib/commissions/own-source";
import { nextPeriod } from "@/lib/commissions/report";
import { adminQuery, asUser, closePool } from "./helpers/harness";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => true }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => { throw new Error("unused"); } }));

type Studio = { id: string; owner: string; ownerUser: string; dov: string; dovUser: string; noa: string; noaUser: string; client: string; service: string };
const studios: string[] = [];
const users: string[] = [];
const ALL = (pay: object) => JSON.stringify([{ id: "all", for: { all: true }, pay }]);
const PCT = (bps: number) => ALL({ type: "percent", bps });

async function user(): Promise<string> {
  const id = randomUUID();
  await adminQuery(`insert into auth.users (id, email) values ($1, $2)`, [id, `${id}@harness.local`]);
  users.push(id);
  return id;
}
async function studio(open = true): Promise<Studio> {
  const id = (await adminQuery(`insert into public.studios (name, slug, owner_email, timezone) values ('Synthetic', $1, 'owner@harness.local', 'America/Toronto') returning id`, [`syn-${randomUUID()}`])).rows[0].id;
  studios.push(id);
  const person = async (name: string, role: string) => {
    const u = await user();
    return [(await adminQuery(`insert into public.practitioners (studio_id, user_id, display_name, email, role) values ($1,$2,$3,$4,$5) returning id`, [id, u, name, `${u}@harness.local`, role])).rows[0].id as string, u];
  };
  const [owner, ownerUser] = await person("Ada", "owner");
  const [dov, dovUser] = await person("Dov", "practitioner");
  const [noa, noaUser] = await person("Noa", "practitioner");
  const client = (await adminQuery(`insert into public.clients (studio_id, name) values ($1, 'Synthetic Client') returning id`, [id])).rows[0].id;
  const service = (await adminQuery(`insert into public.services (studio_id, name, price_cents, modality) values ($1, 'Electrolysis 60', 15000, 'electrolysis') returning id`, [id])).rows[0].id;
  if (open) {
    await adminQuery(`update public.platform_rollouts set mode = 'pilot' where key = 'commissions' and mode = 'off'`);
    await adminQuery(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ('commissions', $1) on conflict do nothing`, [id]);
  }
  return { id, owner, ownerUser, dov, dovUser, noa, noaUser, client, service };
}
let hour = 0;
async function visit(s: Studio, who: string, day: string, charted: { who: string; minutes: number | null }[] = [{ who, minutes: 60 }], status = "completed"): Promise<string> {
  const h = 8 + (hour++ % 12);
  const at = `${day} ${String(h).padStart(2, "0")}:00-05`;
  const id = (await adminQuery(
    `insert into public.appointments (studio_id, client_id, practitioner_id, service_id, starts_at, ends_at, status, duration_minutes) values ($1,$2,$3,$4,$5::timestamptz,$5::timestamptz + interval '60 minutes',$6,60) returning id`,
    [s.id, s.client, who, s.service, at, status])).rows[0].id;
  for (const c of charted) {
    const se = (await adminQuery(`insert into public.sessions (studio_id, client_id, practitioner_id, performed_by_practitioner_id, modality, appointment_id) values ($1,$2,$3,$4,'electrolysis',$5) returning id`, [s.id, s.client, who, c.who, id])).rows[0].id;
    if (c.minutes) await adminQuery(`insert into public.session_blocks (studio_id, session_id, sort_order, minutes_performed) values ($1,$2,1,$3)`, [s.id, se, c.minutes]);
  }
  return id;
}
async function recorded(s: Studio, v: string, cents: number, at: string, method = "paid_cash"): Promise<string> {
  const id = randomUUID();
  await raw(`insert into public.appointment_settlements (id, studio_id, appointment_id, method, amount_cents, currency, recorded_by_practitioner_id, recorded_at) values ($1,$2,$3,$4,$5,'cad',$6,$7)`, [id, s.id, v, method, cents, s.owner, at]);
  return id;
}
// Seeds rows with chosen times. The payment triggers force now(), and are tested by their own suites.
async function raw(sql: string, params: unknown[]) {
  const { Pool } = await import("pg");
  const { resolveLocalDbUrl } = await import("./helpers/harness");
  const pool = new Pool({ connectionString: resolveLocalDbUrl(), max: 1 });
  try {
    await pool.query("set session_replication_role = replica");
    return await pool.query(sql, params);
  } finally {
    await pool.end();
  }
}
async function card(s: Studio, v: string, cents: number, at: string, x: { live?: boolean; reason?: string; status?: string; tax?: number } = {}): Promise<string> {
  const id = randomUUID();
  await raw(`insert into public.payment_charge_attempts (id, studio_id, charge_reason, client_id, appointment_id, session_id, created_by_practitioner_id, amount_cents, currency, status, stripe_livemode, charged_at, tax_cents, stripe_account_id, tax_settings_id, tax_date, subtotal_cents)
             values ($1,$2,$3::text,$4,$5,case when $3::text = 'session_payment' then (select id from public.sessions where appointment_id = $5 limit 1) end,$6,$7::int,'cad',$8,$9,$10::timestamptz,$11::int,'acct_synthetic_test', case when $11::int is not null then gen_random_uuid() end, case when $11::int is not null then $10::timestamptz::date end, case when $11::int is not null then $7::int - $11::int end)`, [id, s.id, x.reason ?? "session_payment", s.client, v, s.owner, cents, x.status ?? "succeeded", x.live ?? true, at, x.tax ?? null]);
  return id;
}
const refundCard = (s: Studio, v: string, attempt: string, cents: number, at: string) =>
  raw(`insert into public.payment_refunds (studio_id, appointment_id, attempt_id, amount_cents, currency, kind, reason, status, submission_id, confirmed_at) values ($1,$2,$3,$4,'cad','payment_reversal','x','succeeded',$5,$6)`, [s.id, v, attempt, cents, randomUUID(), at]);

const call = async (u: string, sql: string, params: unknown[]) => (await asUser(u, (q) => q(`select * from ${sql}`, params))).rows[0];
const word = async (u: string, sql: string, params: unknown[]) => Object.values((await call(u, sql, params)) as object)[0];
const enable = (s: Studio, x: { rev?: number; from?: string; access?: boolean; on?: boolean } = {}) =>
  word(s.ownerUser, `public.save_commission_settings($1,$2,$3,$4,'month','2024-01-01',$5)`, [s.id, x.rev ?? 0, x.on ?? true, x.from ?? "2026-01-01", x.access ?? false]);
const agree = (s: Studio, who: string | null, rules: string, x: { u?: string; from?: string; to?: string | null; version?: number; request?: string } = {}) =>
  word(x.u ?? s.ownerUser, `public.add_commission_agreement($1,$2,$3,$4,$5,$6::jsonb,false,$7)`, [s.id, who, x.version ?? 0, x.from ?? "2026-01-01", x.to ?? null, rules, x.request ?? randomUUID()]);
const read = async (u: string, s: Studio, live = true): Promise<Source | null> => (await call(u, `public.commission_source($1,$2) as source`, [s.id, live]) as { source: Source | null }).source;
/** What the app's server reads for a signed-in practitioner. */
const own = async (s: Studio, who: string): Promise<Source | null> => (await adminQuery(`select public.commission_own_source($1,$2,true) as source`, [s.id, who])).rows[0].source;
const finalize = async (s: Studio, who: string, end: string, x: { u?: string; source?: Source; request?: string; lines?: unknown } = {}) => {
  const src = x.source ?? (await read(s.ownerUser, s))!;
  const d = draftStatement(src, openBook(src), who, "cad", { start: `${end.slice(0, 7)}-01`, end });
  return (await call(x.u ?? s.ownerUser, `public.finalize_commission_statement($1,$2,'cad',$3,$4,true,$5,$6::jsonb,$7)`,
    [s.id, who, d.period.start, d.period.end, src.fingerprint, JSON.stringify(x.lines ?? statementLines(d)), x.request ?? randomUUID()])) as { result: string; statement_id: string | null };
};
const commission = (src: Source, who?: string) => totals(src, openBook(src), "cad", null, who);

let s: Studio;
let other: Studio;
beforeAll(async () => {
  s = await studio();
  other = await studio();
}, 60_000);
afterAll(async () => {
  for (const id of studios) await raw(`delete from public.studios where id = $1`, [id]).catch(() => undefined);
  await closePool();
});

describe("0620 and 0621: switching it on", () => {
  it("is closed until the rollout includes the studio, and only the owner can switch it on", async () => {
    const closed = await studio(false);
    expect(await enable(closed)).toBe("not_available");
    expect(await word(s.dovUser, `public.save_commission_settings($1,0,true,'2026-01-01','month','2024-01-01',true)`, [s.id])).toBe("not_authorized");
    expect(await word(other.ownerUser, `public.save_commission_settings($1,0,true,'2026-01-01','month','2024-01-01',true)`, [s.id])).toBe("not_authorized");
    expect(await enable(s)).toBe("saved");
    expect(await enable(s, { rev: 0 })).toBe("changed");
    expect(await read(s.ownerUser, s)).not.toBeNull();
  });
  it("keeps every rollout key that was there before", async () => {
    const keys = (await adminQuery(`select pg_get_constraintdef(oid) d from pg_constraint where conname = 'platform_rollouts_key_check'`)).rows[0].d as string;
    for (const k of ["charting_new_view_xcell", "front_desk", "split_payments", "studio_taxes", "machine_switches", "commissions"]) expect(keys).toContain(k);
  });
});

describe("agreements", () => {
  it("refuses a rate above 100% in the database too, whoever asks", async () => {
    for (const bad of [PCT(12000), PCT(-1), ALL({ type: "percent", bps: 40.5 }), "[]", ALL({ type: "tiers", tiers: [{ from_cents: 0, bps: 3500 }, { from_cents: 0, bps: 4500 }] }),
      ALL({ type: "tiers", tiers: [{ from_cents: 0, bps: 12000 }] }), JSON.stringify([{ id: "a", for: { modalities: ["laser"] }, pay: { type: "none" } }]),
      JSON.stringify([{ id: "a", for: { all: true }, pay: { type: "none" } }, { id: "b", for: { modalities: ["laser"] }, pay: { type: "none" } }, { id: "c", for: { modalities: ["laser"] }, pay: { type: "none" } }]),
      JSON.stringify([{ id: "a", for: { all: true }, pay: { type: "none" } }, { id: "b", for: { services: [other.service] }, pay: { type: "none" } }])])
      expect([bad, await agree(s, s.dov, bad)]).toEqual([bad, "invalid_rules"]);
    await expect(adminQuery(`insert into public.commission_agreements (studio_id, practitioner_id, version, effective_from, rules, request_id, created_by) values ($1,$2,99,'2026-01-01',$3::jsonb,$4,$5)`, [s.id, s.dov, PCT(12000), randomUUID(), s.owner])).rejects.toThrow(/rules_check/);
  });
  it("refuses dates without an end or a beginning", async () => {
    expect(await agree(s, s.dov, PCT(4000), { from: "-infinity" })).toBe("invalid_dates");
    expect(await agree(s, s.dov, PCT(4000), { to: "infinity" })).toBe("invalid_dates");
    expect(await word(s.ownerUser, `public.save_commission_settings($1,1,true,'-infinity','month','2024-01-01',false)`, [s.id])).toBe("invalid");
  });
  it("saves once for a repeated request, and refuses a second editor's stale copy", async () => {
    const request = randomUUID();
    expect(await agree(s, s.dov, PCT(4000), { request })).toBe("saved");
    expect(await agree(s, s.dov, PCT(4000), { request })).toBe("saved");
    expect((await adminQuery(`select count(*)::int n from public.commission_agreements where studio_id=$1 and practitioner_id=$2`, [s.id, s.dov])).rows[0].n).toBe(1);
    expect(await agree(s, s.dov, PCT(9000), { version: 0 })).toBe("changed");
    const race = await Promise.all([agree(s, s.noa, PCT(4500)), agree(s, s.noa, PCT(3000))]);
    expect(race.sort()).toEqual(["changed", "saved"]);
  });
  it("refuses other studios' people, practitioners as editors, and any edit in place", async () => {
    expect(await agree(s, other.dov, PCT(4000))).toBe("not_authorized");
    expect(await agree(s, s.dov, PCT(9900), { u: s.dovUser, version: 1 })).toBe("not_authorized");
    await expect(adminQuery(`update public.commission_agreements set rules = $2::jsonb where studio_id = $1`, [s.id, PCT(1)])).rejects.toThrow(/history/);
    await expect(asUser(s.ownerUser, (q) => q(`insert into public.commission_agreements (studio_id, version, effective_from, rules, request_id, created_by) values ($1,9,'2026-01-01',$2::jsonb,$3,$4)`, [s.id, PCT(1), randomUUID(), s.owner]))).rejects.toThrow(/permission denied/);
    await expect(asUser(s.ownerUser, (q) => q(`delete from public.commission_agreements`))).rejects.toThrow(/permission denied/);
  });
});

describe("Hone's own payment records become commission", () => {
  it("counts cards, cash and confirmed transfers, and leaves out tax, fees, test cards and failed cards", async () => {
    const t = await studio();
    await enable(t);
    await agree(t, t.dov, PCT(4000));
    const v = await visit(t, t.dov, "2026-03-10");
    const c = await card(t, v, 11300, "2026-03-10T16:00:00Z", { tax: 1300 });
    await card(t, v, 9000, "2026-03-10T16:01:00Z", { live: false });
    await card(t, v, 9000, "2026-03-10T16:02:00Z", { status: "failed" });
    await card(t, v, 9000, "2026-03-10T16:03:00Z", { reason: "no_show_fee" });
    const w = await visit(t, t.dov, "2026-03-11");
    await recorded(t, w, 5000, "2026-03-11T16:00:00Z", "paid_e_transfer");
    await recorded(t, await visit(t, t.dov, "2026-03-12"), 7000, "2026-03-12T16:00:00Z", "still_owes");
    expect(commission((await read(t.ownerUser, t))!).commission).toBe(4000 + 2000);
    await refundCard(t, v, c, 5650, "2026-03-20T16:00:00Z");
    expect(commission((await read(t.ownerUser, t))!).commission).toBe(2000 + 2000);
  });
  it("a corrected amount takes the old one back on the day it was corrected", async () => {
    const t = await studio();
    await enable(t);
    await agree(t, t.dov, PCT(4000));
    const v = await visit(t, t.dov, "2026-03-10");
    const first = await recorded(t, v, 10000, "2026-03-10T16:00:00Z");
    const second = randomUUID();
    await raw(`update public.appointment_settlements set superseded_at = '2026-04-02T15:00:00Z', superseded_by_settlement_id = $2 where id = $1`, [first, second]);
    await raw(`insert into public.appointment_settlements (id, studio_id, appointment_id, method, amount_cents, currency, recorded_by_practitioner_id, recorded_at, supersedes_id, supersede_reason) values ($1,$2,$3,'paid_cash',8000,'cad',$4,'2026-04-02T15:00:00Z',$5,'typo')`, [second, t.id, v, t.owner, first]);
    const entries = openBook((await read(t.ownerUser, t))!).entries;
    expect(entries.map((e) => [e.on, e.amount]).sort()).toEqual([["2026-03-10", 4000], ["2026-04-02", -4000], ["2026-04-02", 3200]]);
  });
  // Needs 0622: the owner corrects a first payment, and the new row keeps the day the money came in.
  const correct = async (t: Studio, v: string, from: string, amount: number, came: string, at: string) => {
    const id = randomUUID();
    await raw(`update public.appointment_settlements set superseded_at = $3::timestamptz, superseded_by_settlement_id = $2 where id = $1`, [from, id, at]);
    await raw(`insert into public.appointment_settlements (id, studio_id, appointment_id, method, amount_cents, currency, recorded_by_practitioner_id, recorded_at, received_at, supersedes_id, supersede_reason) values ($1,$2,$3,'paid_cash',$4,'cad',$5,$6::timestamptz,$7::timestamptz,$8,'typed wrong')`, [id, t.id, v, amount, t.owner, at, came, from]);
    return id;
  };
  it("counts a corrected first payment on the day the money came in, so a rate with steps is right", async () => {
    const t = await studio();
    await enable(t);
    await agree(t, t.dov, ALL({ type: "tiers", tiers: [{ from_cents: 0, bps: 2700 }, { from_cents: 50000, bps: 4500 }] }));
    const v = await visit(t, t.dov, "2026-03-10"), came = "2026-03-10T16:00:00Z";
    const typed = await recorded(t, v, 100, came);
    await recorded(t, await visit(t, t.dov, "2026-03-20"), 10000, "2026-03-20T16:00:00Z");
    const once = await correct(t, v, typed, 40000, came, "2026-04-02T15:00:00Z");
    await correct(t, v, once, 50000, came, "2026-04-03T15:00:00Z");
    expect(openBook((await read(t.ownerUser, t))!).entries.map((e) => [e.on, e.amount])).toEqual([["2026-03-10", 13500], ["2026-03-20", 4500]]);
  });
  it("OPS's example: 30%, then 50% above 100.00, and a payment of January typed as 100.00 and corrected to 90.00 in February, is 75.00 for January", async () => {
    const t = await studio();
    await enable(t);
    await agree(t, t.dov, ALL({ type: "tiers", tiers: [{ from_cents: 0, bps: 3000 }, { from_cents: 10000, bps: 5000 }] }));
    await recorded(t, await visit(t, t.dov, "2026-01-12"), 10000, "2026-01-12T16:00:00Z");
    const b = await visit(t, t.dov, "2026-01-20"), came = "2026-01-20T16:00:00Z";
    await correct(t, b, await recorded(t, b, 10000, came), 9000, came, "2026-02-02T15:00:00Z");
    const entries = openBook((await read(t.ownerUser, t))!).entries;
    expect(entries.map((e) => [e.on, e.amount])).toEqual([["2026-01-12", 3000], ["2026-01-20", 4500]]);
  });
  it("leaves a closed statement alone when a first payment is corrected later, and puts the difference in the next one", async () => {
    const t = await studio();
    await enable(t);
    await agree(t, t.dov, PCT(4000));
    const v = await visit(t, t.dov, "2026-03-10"), came = "2026-03-10T16:00:00Z", typed = await recorded(t, v, 10000, came);
    expect((await finalize(t, t.dov, "2026-03-31")).result).toBe("finalized");
    await correct(t, v, typed, 8000, came, "2026-04-02T15:00:00Z");
    const { entries } = openBook((await read(t.ownerUser, t))!);
    expect(entries.filter((e) => e.statement).map((e) => [e.on, e.amount])).toEqual([["2026-03-10", 4000]]);
    expect(entries.filter((e) => !e.statement).map((e) => [e.on, e.amount]).sort()).toEqual([["2026-04-01", -4000], ["2026-04-01", 3200]]);
  });
  it("takes the tax share from the bill a payment was taken on, after a mistyped first payment was corrected", async () => {
    // Needs 0622, which adds the balance bill of a part-paid visit.
    const t = await studio();
    await enable(t);
    await agree(t, t.dov, PCT(4000));
    const v = await visit(t, t.dov, "2026-03-10");
    const mistyped = await recorded(t, v, 11297, "2026-03-10T16:00:00Z");
    const right = randomUUID(), cents = randomUUID(), bill = randomUUID(), less = randomUUID();
    await raw(`update public.appointment_settlements set superseded_at = '2026-03-11T15:00:00Z', superseded_by_settlement_id = $2 where id = $1`, [mistyped, right]);
    await raw(`insert into public.appointment_settlements (id, studio_id, appointment_id, method, amount_cents, currency, recorded_by_practitioner_id, recorded_at, supersedes_id, supersede_reason) values ($1,$2,$3,'paid_cash',1000,'cad',$4,'2026-03-11T15:00:00Z',$5,'typed wrong')`, [right, t.id, v, t.owner, mistyped]);
    const settings = randomUUID();
    const version = (id: string, total: number, tax: number, opening: string, before: string | null, next: string | null, at: string) =>
      raw(`insert into public.visit_bills (id, studio_id, appointment_id, currency, total_cents, subtotal_cents, tax_cents, tax_settings_id, tax_date, created_by_practitioner_id, created_at, supersedes_id, supersede_reason, superseded_at, superseded_by_id, opening_settlement_id)
           values ($1,$2,$3,'cad',$4::int,$4::int - $5::int,$5::int,$6,'2026-03-10',$7,$8::timestamptz,$9::uuid,case when $9::uuid is null then null else 'x' end,case when $10::uuid is null then null else now() end,$10::uuid,$11)`,
        [id, t.id, v, total, tax, settings, t.owner, at, before, next, opening]);
    await version(cents, 3, 3, mistyped, null, bill, "2026-03-10T16:00:00Z");
    await version(bill, 11300, 1300, right, cents, less, "2026-03-11T15:00:00Z");
    await version(less, 5650, 650, right, bill, null, "2026-03-13T15:00:00Z");
    const paid = (on: string, amount: number, at: string) =>
      raw(`insert into public.visit_external_payments (studio_id, appointment_id, bill_id, method, amount_cents, currency, state, submission_id, recorded_by_practitioner_id, recorded_at, confirmed_by_practitioner_id, confirmed_at) values ($1,$2,$3,'paid_cash',$4,'cad','confirmed',$5,$6,$7::timestamptz,$6,$7::timestamptz)`, [t.id, v, on, amount, randomUUID(), t.owner, at]);
    await paid(bill, 2260, "2026-03-12T16:00:00Z");
    await paid(less, 3390, "2026-03-14T16:00:00Z");
    const entries = openBook((await read(t.ownerUser, t))!).entries.filter((e) => e.on >= "2026-03-12");
    expect(entries.map((e) => [e.on, e.amount])).toEqual([["2026-03-12", 800], ["2026-03-14", 1200]]);
  });
  it("a refund row can only name a payment, never another refund", async () => {
    const cols = (await adminQuery(`select column_name from information_schema.columns where table_name = 'payment_refunds' and column_name like '%refund_id%'`)).rows.map((r) => r.column_name);
    expect(cols).toEqual(["stripe_refund_id"]);
    const checks = (await adminQuery(`select pg_get_constraintdef(oid) d from pg_constraint where conname = 'payment_refunds_one_payment_check'`)).rows[0].d;
    expect(checks).toContain("attempt_id IS NOT NULL");
  });
  it("uses the studio's own calendar day: 11:30 pm in Toronto stays in its month", async () => {
    const t = await studio();
    await enable(t);
    await agree(t, t.dov, PCT(4000));
    await recorded(t, await visit(t, t.dov, "2026-01-31"), 10000, "2026-02-01T04:30:00Z");
    expect(openBook((await read(t.ownerUser, t))!).entries[0].on).toBe("2026-01-31");
  });
});

describe("shared visits", () => {
  it("wait for the owner, split by what the owner states, and keep every version", async () => {
    const t = await studio();
    await enable(t);
    await agree(t, t.dov, PCT(4000));
    await agree(t, t.noa, PCT(5000));
    const v = await visit(t, t.dov, "2026-03-10", [{ who: t.dov, minutes: 60 }, { who: t.noa, minutes: 30 }]);
    await recorded(t, v, 30000, "2026-03-10T17:00:00Z");
    let src = (await read(t.ownerUser, t))!;
    expect(openBook(src).reviews).toEqual([{ visit: v, reason: "confirm_people" }]);
    const save = (item: object, u = t.ownerUser) => word(u, `public.save_visit_contributions($1,$2::jsonb,$3)`, [t.id, JSON.stringify([{ visit: v, expected_version: 0, ...item }]), randomUUID()]);
    const people = [{ who: t.dov, minutes: 60 }, { who: t.noa, minutes: 30 }];
    expect(await save({ mode: "pool", pool_bps: 12000, split: "time", people })).toBe("invalid");
    expect(await save({ mode: "own_rates", split: "custom", people: [{ who: t.dov, share_bps: 5000 }, { who: t.noa, share_bps: 4000 }] })).toBe("invalid");
    expect(await save({ mode: "own_rates", split: "time", people: [{ who: other.dov, minutes: 5 }] })).toBe("not_authorized");
    expect(await save({ mode: "pool", pool_bps: 4000, split: "time", people }, t.dovUser)).toBe("not_authorized");
    expect(await save({ mode: "pool", pool_bps: 4000, split: "time", people })).toBe("saved");
    expect(await save({ mode: "pool", pool_bps: 4000, split: "time", people })).toBe("changed");
    expect(await save({ expected_version: 1, mode: "own_rates", split: "equal", people: [{ who: t.dov }, { who: t.noa }] })).toBe("invalid");
    src = (await read(t.ownerUser, t))!;
    expect([commission(src, t.dov).commission, commission(src, t.noa).commission]).toEqual([8000, 4000]);
    expect(await save({ expected_version: 1, reason: "Noa stayed the whole time", mode: "own_rates", split: "equal", people: [{ who: t.dov }, { who: t.noa }] })).toBe("saved");
    expect((await adminQuery(`select count(*)::int n from public.visit_contribution_sets where appointment_id = $1`, [v])).rows[0].n).toBe(2);
  });
  it("saves a batch completely or not at all", async () => {
    const t = await studio();
    await enable(t);
    const v = await visit(t, t.dov, "2026-03-10", []);
    const good = { visit: v, expected_version: 0, mode: "own_rates", split: "equal", people: [{ who: t.dov }] };
    expect(await word(t.ownerUser, `public.save_visit_contributions($1,$2::jsonb,$3)`, [t.id, JSON.stringify([good, { ...good, visit: randomUUID() }]), randomUUID()])).toBe("not_authorized");
    expect((await adminQuery(`select count(*)::int n from public.visit_contribution_sets where appointment_id = $1`, [v])).rows[0].n).toBe(0);
  });
});

describe("statements", () => {
  it("freeze, refuse a stale calculation, refuse a second one, and take later changes as corrections", async () => {
    const t = await studio();
    await enable(t);
    await agree(t, t.dov, PCT(4000));
    const v = await visit(t, t.dov, "2026-03-10");
    const c = await card(t, v, 30000, "2026-03-10T16:00:00Z");
    const stale = (await read(t.ownerUser, t))!;
    await recorded(t, await visit(t, t.dov, "2026-03-12"), 10000, "2026-03-12T16:00:00Z");
    expect((await finalize(t, t.dov, "2026-03-31", { source: stale })).result).toBe("changed");
    expect((await finalize(t, t.dov, "2026-03-31", { u: t.dovUser })).result).toBe("not_authorized");
    const twice = await Promise.all([finalize(t, t.dov, "2026-03-31"), finalize(t, t.dov, "2026-03-31")]);
    expect(twice.map((x) => x.result).sort()).toEqual(["already_finalized", "finalized"]);
    const st = twice.find((x) => x.statement_id)!.statement_id!;
    expect(await agree(t, t.dov, PCT(9000), { version: 1, from: "2026-03-15" })).toBe("period_closed");
    expect(await agree(t, t.dov, PCT(5000), { version: 1, from: "2026-04-01" })).toBe("saved");
    await refundCard(t, v, c, 5000, "2026-04-05T16:00:00Z");
    const src = (await read(t.ownerUser, t))!;
    expect(src.statements[0].due_cents).toBe(16000);
    expect(draftStatement(src, openBook(src), t.dov, "cad", { start: "2026-04-01", end: "2026-04-30" }).due).toBe(-2000);
    for (const sql of [`update public.commission_statements set due_cents = 1 where id = $1`, `update public.commission_statement_lines set amount_cents = 1 where statement_id = $1`]) await expect(adminQuery(sql, [st])).rejects.toThrow(/history/);
  });
  it("accept everything the calculator produces, over three months of random visits, refunds and corrections", async () => {
    const t = await studio();
    await enable(t);
    await agree(t, t.dov, ALL({ type: "tiers", tiers: [{ from_cents: 0, bps: 3500 }, { from_cents: 60000, bps: 4500 }] }));
    await agree(t, t.noa, JSON.stringify([{ id: "a", for: { modalities: ["electrolysis"] }, pay: { type: "fixed", cents: 2500, earned: "completed" } }, { id: "all", for: { all: true }, pay: { type: "percent", bps: 3333 } }]));
    let seed = 7;
    const rnd = (m: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % m;
    const paid: { v: string; c: string; left: number }[] = [];
    for (const month of ["03", "04", "05"]) {
      for (let i = 0; i < 8; i++) {
        const day = `2026-${month}-${10 + rnd(15)}`, v = await visit(t, t.dov, day), gross = 100 + rnd(40000);
        const c = await card(t, v, gross, `${day}T18:00:00Z`);
        paid.push({ v, c, left: gross });
        if (rnd(2)) {
          const people = [{ who: t.dov, minutes: 1 + rnd(60) }, { who: t.noa, minutes: 1 + rnd(60) }];
          expect(await word(t.ownerUser, `public.save_visit_contributions($1,$2::jsonb,$3)`, [t.id, JSON.stringify([{ visit: v, expected_version: 0, split: "time", people, ...(rnd(2) ? { mode: "pool", pool_bps: rnd(10001) } : { mode: "own_rates" }) }]), randomUUID()])).toBe("saved");
        }
      }
      for (let i = 0; i < 4; i++) {
        const p = paid[rnd(paid.length)], back = Math.min(p.left, 1 + rnd(20000));
        if (back > 0) { p.left -= back; await refundCard(t, p.v, p.c, back, `2026-${month}-27T18:00:00Z`); }
      }
      const end = `2026-${month}-${month === "04" ? 30 : 31}`;
      for (const who of [t.dov, t.noa]) expect((await finalize(t, who, end)).result).toBe("finalized");
    }
  });
  it("saves nothing when one line is wrong", async () => {
    const t = await studio();
    await enable(t);
    await agree(t, t.dov, PCT(4000));
    await recorded(t, await visit(t, t.dov, "2026-03-10"), 10000, "2026-03-10T16:00:00Z");
    const before = (await read(t.ownerUser, t))!;
    const visitId = before.visits[0].id, event = before.visits[0].events[0].key;
    const line = { key: `${event}|${t.dov}`, on: "2026-03-10", kind: "earned", visit: visitId, agreement: null, qualifying: 0, amount: 5, detail: {} };
    for (const lines of [[line, line], [{ ...line, visit: randomUUID() }], [{ ...line, visit: null }], [{ ...line, on: "2026-04-02" }], [{ ...line, kind: "gift" }], [{ ...line, kind: "bonus" }],
      [{ ...line, key: "made-up|x" }], [{ ...line, key: `made-up|${t.dov}` }], [{ ...line, key: `${event}|${t.noa}` }], [{ ...line, key: `adjustment:${randomUUID()}|${t.dov}`, kind: "bonus" }],
      [{ ...line, amount: 10002 }], [{ ...line, amount: -500 }], [{ ...line, amount: null }], [{ ...line, detail: { client: "Synthetic Client" } }], [{ ...line, agreement: randomUUID() }]]) expect((await finalize(t, t.dov, "2026-03-31", { lines })).result).toBe("invalid");
    expect((await adminQuery(`select count(*)::int n from public.commission_statements where studio_id = $1`, [t.id])).rows[0].n).toBe(0);
  });
  it("record a payment once, let it be undone with a reason, and carry a balance below zero", async () => {
    const t = await studio();
    await enable(t);
    await agree(t, t.dov, PCT(4000));
    const v = await visit(t, t.dov, "2026-03-10");
    const c = await card(t, v, 10000, "2026-03-10T16:00:00Z");
    const st = (await finalize(t, t.dov, "2026-03-31")).statement_id!;
    const pay = (u = t.ownerUser, statement = st) => word(u, `public.record_commission_payment($1,$2,'2026-04-01','e_transfer',$3)`, [t.id, statement, randomUUID()]);
    expect(await pay(t.dovUser)).toBe("not_authorized");
    expect((await Promise.all([pay(), pay()])).sort()).toEqual(["already_paid", "recorded"]);
    const id = (await adminQuery(`select id from public.commission_payments where statement_id = $1`, [st])).rows[0].id;
    expect(await word(t.ownerUser, `public.void_commission_payment($1,$2,' ')`, [t.id, id])).toBe("invalid");
    expect(await word(t.ownerUser, `public.void_commission_payment($1,$2,'Wrong day')`, [t.id, id])).toBe("voided");
    // A request id stands for one payment: it can't be replayed for another statement, or once the payment is taken off.
    const once = randomUUID(), again = (statement: string) => word(t.ownerUser, `public.record_commission_payment($1,$2,'2026-04-01','e_transfer',$3)`, [t.id, statement, once]);
    expect([await again(st), await again(st), await again(randomUUID())]).toEqual(["recorded", "recorded", "invalid"]);
    const paid = (await adminQuery(`select id from public.commission_payments where request_id = $1`, [once])).rows[0].id;
    expect(await word(t.ownerUser, `public.void_commission_payment($1,$2,'Again')`, [t.id, paid])).toBe("voided");
    expect(await again(st)).toBe("invalid");
    expect(await pay()).toBe("recorded");
    await refundCard(t, v, c, 10000, "2026-04-05T16:00:00Z");
    const april = (await finalize(t, t.dov, "2026-04-30")).statement_id!;
    expect(await pay(t.ownerUser, april)).toBe("nothing_due");
    await recorded(t, await visit(t, t.dov, "2026-05-02"), 20000, "2026-05-02T16:00:00Z");
    await finalize(t, t.dov, "2026-05-31");
    const src = (await read(t.ownerUser, t))!;
    expect(src.statements.map((x) => [x.due_cents, x.brought_forward_cents])).toEqual([[4000, 0], [-4000, 0], [4000, -4000]]);
    expect(commission(src).outstanding).toBe(4000);
  });
  it("adjustments need a reason, are undone once, and cannot be dated ahead", async () => {
    const add = (amount: number, x: { reason?: string; reverses?: string | null; on?: string; kind?: string; u?: string } = {}) =>
      word(x.u ?? s.ownerUser, `public.add_commission_adjustment($1,$2,'cad',$3,$4,$5,$6,$7,$8)`, [s.id, s.dov, x.kind ?? "bonus", amount, x.on ?? "2026-03-01", x.reason ?? "Extra Saturday", x.reverses ?? null, randomUUID()]);
    expect(await add(5000, { reason: "  " })).toBe("invalid");
    expect(await add(-5000)).toBe("invalid");
    expect(await add(5000, { on: "2999-01-01" })).toBe("invalid");
    expect(await add(5000, { u: s.dovUser })).toBe("not_authorized");
    expect(await add(5000)).toBe("saved");
    const id = (await adminQuery(`select id from public.commission_adjustments where studio_id = $1`, [s.id])).rows[0].id;
    expect(await add(-4000, { reverses: id })).toBe("invalid");
    expect(await add(-5000, { reverses: id })).toBe("saved");
    expect(await add(-5000, { reverses: id })).toBe("already_reversed");
  });
});

describe("records that must not break or move commission", () => {
  it("huge minutes on one chart ask the owner instead of stopping the studio", async () => {
    const t = await studio();
    await enable(t);
    await agree(t, null, PCT(4000));
    const v = await visit(t, t.dov, "2026-03-10", [{ who: t.dov, minutes: 60 }, { who: t.noa, minutes: 2147483647 }, { who: t.noa, minutes: 2147483647 }]);
    await recorded(t, v, 30000, "2026-03-10T17:00:00Z");
    const src = (await read(t.ownerUser, t))!;
    expect(src.visits[0].chart.find((p) => p.who === t.noa)!.minutes).toBeNull();
    expect(openBook(src).reviews).toEqual([{ visit: v, reason: "minutes_missing" }]);
  });
  it("someone else on a finalized chart takes nothing from the person who was paid", async () => {
    const t = await studio();
    await enable(t);
    await agree(t, null, PCT(4000));
    const v = await visit(t, t.dov, "2026-03-10");
    await recorded(t, v, 30000, "2026-03-10T17:00:00Z");
    await finalize(t, t.dov, "2026-03-31");
    await adminQuery(`update public.sessions set performed_by_practitioner_id = $1 where appointment_id = $2`, [t.noa, v]);
    const book = openBook((await read(t.ownerUser, t))!);
    expect([book.reviews, book.entries.filter((e) => !e.statement)]).toEqual([[{ visit: v, reason: "confirm_people" }], []]);
  });
  it("a refund seen in Stripe waits for the owner, then counts once acknowledged", async () => {
    const t = await studio();
    await enable(t);
    await agree(t, null, PCT(4000));
    const v = await visit(t, t.dov, "2026-03-10");
    const c = await card(t, v, 30000, "2026-03-10T16:00:00Z");
    await raw(`insert into public.payment_refund_reviews (studio_id, attempt_id, appointment_id, stripe_refund_id, stripe_refund_status, amount_cents, currency, stripe_event_id, stripe_event_created, reason_code)
               values ($1,$2,$3,$4,'succeeded',20000,'cad',$5,1773331200,'partial_dashboard_refund')`, [t.id, c, v, `re_${randomUUID().replaceAll("-", "")}`, `evt_${randomUUID().replaceAll("-", "")}`]);
    expect(openBook((await read(t.ownerUser, t))!).reviews).toEqual([{ visit: v, reason: "refund_unclear" }]);
    await raw(`update public.payment_refund_reviews set resolved_at = now(), closed_code = 'acknowledged', resolved_by_practitioner_id = $2 where attempt_id = $1`, [c, t.owner]);
    expect(commission((await read(t.ownerUser, t))!).commission).toBe(4000);
  });
  it("test payments never count for a studio with real ones, and a closed period can't be reopened by dates", async () => {
    const t = await studio();
    await enable(t);
    await agree(t, null, PCT(4000));
    await card(t, await visit(t, t.dov, "2026-03-10"), 30000, "2026-03-10T16:00:00Z");
    expect(await read(t.ownerUser, t, false)).toBeNull();
    await finalize(t, t.dov, "2026-03-31");
    const src = (await read(t.ownerUser, t))!;
    for (const [start, end, result] of [["2026-01-01", "2026-04-30", "already_finalized"], ["-infinity", "2026-04-30", "invalid"], ["2026-04-01", "2026-04-30", "finalized"]])
      expect((await call(t.ownerUser, `public.finalize_commission_statement($1,$2,'cad',$3,$4,true,$5,'[]'::jsonb,$6)`, [t.id, t.dov, start, end, src.fingerprint, randomUUID()]) as { result: string }).result).toBe(result);
  });
  it("rates with steps cover whole months", async () => {
    const t = await studio();
    await enable(t);
    const steps = ALL({ type: "tiers", tiers: [{ from_cents: 0, bps: 3500 }, { from_cents: 500000, bps: 4500 }] });
    expect(await agree(t, t.dov, steps, { from: "2026-03-15" })).toBe("whole_months");
    expect(await agree(t, t.dov, steps, { from: "2026-03-01", to: "2026-04-15" })).toBe("whole_months");
    expect(await agree(t, t.dov, steps, { from: "2026-03-01", to: "2026-04-30" })).toBe("saved");
  });
});

describe("found by the second independent review", () => {
  it("a month with nothing in it can be passed over", async () => {
    const t = await studio();
    await enable(t);
    await agree(t, t.dov, PCT(4000));
    await recorded(t, await visit(t, t.dov, "2026-03-10"), 10000, "2026-03-10T16:00:00Z");
    expect((await finalize(t, t.dov, "2026-03-31")).result).toBe("finalized");
    await recorded(t, await visit(t, t.dov, "2026-05-10"), 20000, "2026-05-10T16:00:00Z");
    const src = (await read(t.ownerUser, t))!;
    expect(nextPeriod(src, openBook(src), t.dov, "cad")).toEqual({ start: "2026-05-01", end: "2026-05-31" });
    expect((await finalize(t, t.dov, "2026-05-31")).result).toBe("finalized");
    expect(commission((await read(t.ownerUser, t))!, t.dov).outstanding).toBe(12000);
  });
  it("both versions of the studio currency command still work with these tables present", async () => {
    const t = await studio();
    const v2 = (country: string, cur: string) => adminQuery(`select out_result from public.initialize_studio_payment_jurisdiction_from_history_v2($1,$2,$3,'harness','test','ref-1',true)`, [t.id, country, cur]);
    await enable(t);
    await word(t.ownerUser, `public.add_commission_adjustment($1,$2,'cad','bonus',5000,'2026-03-01','Extra day',null,$3)`, [t.id, t.dov, randomUUID()]);
    expect((await v2("US", "usd")).rows[0].out_result).toBe("refused_currency_history");
    expect((await v2("CA", "cad")).rows[0].out_result).toBe("initialized");
    expect((await adminQuery(`select out_result from public.initialize_studio_payment_jurisdiction_from_history($1,'CA','cad','harness','test','ref-1',true)`, [(await studio()).id])).rows[0].out_result).toBe("initialized");
  });
  it("a card payment with no visit on the calendar isn't counted, and the owner is told", async () => {
    const t = await studio();
    await enable(t);
    await agree(t, t.dov, PCT(4000));
    const v = await visit(t, t.dov, "2026-03-10");
    const c = await card(t, v, 30000, "2026-03-10T16:00:00Z");
    await raw(`update public.sessions set appointment_id = null where appointment_id = $1`, [v]);
    await raw(`update public.payment_charge_attempts set appointment_id = null where id = $1`, [c]);
    const src = (await read(t.ownerUser, t))!;
    expect(src.unlinked).toEqual([{ on: "2026-03-10", cents: 30000, currency: "cad" }]);
    expect(commission(src).commission).toBe(0);
  });
  it("the owner starts with no commission, as a version they can change", async () => {
    const t = await studio();
    await enable(t);
    await agree(t, null, PCT(4000));
    await recorded(t, await visit(t, t.owner, "2026-03-10"), 100000, "2026-03-10T16:00:00Z");
    let src = (await read(t.ownerUser, t))!;
    expect([commission(src).commission, openBook(src).reviews]).toEqual([0, []]);
    expect(await agree(t, t.owner, ALL({ type: "studio" }), { version: 1 })).toBe("saved");
    src = (await read(t.ownerUser, t))!;
    expect(commission(src, t.owner).commission).toBe(40000);
    expect(await enable(t, { rev: 1 })).toBe("saved");
    expect((await read(t.ownerUser, t))!.agreements).toHaveLength(3);
    expect(await agree(t, null, ALL({ type: "studio" }), { version: 1 })).toBe("invalid_rules");
  });
  it("a set amount in a statement must be the one in the agreement", async () => {
    const t = await studio();
    await enable(t);
    await agree(t, t.dov, PCT(4000));
    const v = await visit(t, t.dov, "2026-03-10");
    await recorded(t, v, 10000, "2026-03-10T16:00:00Z");
    const src = (await read(t.ownerUser, t))!;
    const agreement = src.agreements.find((a) => a.practitioner_id === t.dov)!.id;
    const line = (amount: number) => [{ key: `done:${v}|${t.dov}`, on: "2026-03-10", kind: "earned", visit: v, agreement, qualifying: 0, amount, detail: { type: "completed" } }];
    expect((await finalize(t, t.dov, "2026-03-31", { lines: line(200000) })).result).toBe("invalid");
    expect(await agree(t, t.dov, ALL({ type: "fixed", cents: 2500, earned: "completed" }), { version: 1 })).toBe("saved");
    expect((await finalize(t, t.dov, "2026-03-31")).result).toBe("finalized");
  });
});

describe("who can see what", () => {
  let t: Studio;
  const TABLES = ["commission_settings", "commission_agreements", "visit_contribution_sets", "visit_contributions", "commission_statements", "commission_statement_lines", "commission_adjustments", "commission_payments", "commission_events"];
  beforeAll(async () => {
    t = await studio();
    await enable(t);
    await agree(t, null, PCT(1000));
    await agree(t, t.dov, PCT(4000));
    await agree(t, t.noa, PCT(5000));
    await recorded(t, await visit(t, t.dov, "2026-03-10"), 10000, "2026-03-10T16:00:00Z");
    await recorded(t, await visit(t, t.noa, "2026-03-11"), 20000, "2026-03-11T16:00:00Z");
    await finalize(t, t.dov, "2026-03-31");
    await finalize(t, t.noa, "2026-03-31");
  }, 60_000);
  const count = async (u: string, table: string) => Number((await asUser(u, (q) => q(`select count(*) n from public.${table} where studio_id = $1`, [t.id]))).rows[0].n);

  it("a practitioner reads nothing from the database, before or after the owner allows it", async () => {
    for (const rev of [1, 2]) {
      expect(await read(t.dovUser, t)).toBeNull();
      for (const table of TABLES) expect([table, await count(t.dovUser, table)]).toEqual([table, 0]);
      if (rev === 1) { expect(await own(t, t.dov)).toBeNull(); expect(await enable(t, { rev: 1, access: true })).toBe("saved"); }
    }
  });
  it("the server's copy becomes only their own: no colleague, no client, and the owner's exact amounts", async () => {
    const all = (await own(t, t.dov))!;
    expect(all.fingerprint).toBeUndefined();
    const mine = ownPart(all, t.dov);
    expect(mine.source.visits).toHaveLength(1);
    expect(mine.source.statements.map((x) => x.practitioner_id)).toEqual([t.dov]);
    expect(JSON.stringify([mine.source, mine.book.entries])).not.toContain(t.noa);
    const owner = (await read(t.ownerUser, t))!;
    expect(totals(mine.source, mine.book, "cad", null)).toEqual(totals(owner, openBook(owner), "cad", null, t.dov));
    expect(await own(t, other.dov)).toBeNull();
  });
  it("loses it when they leave, or when the owner turns it off", async () => {
    await adminQuery(`update public.practitioners set active = false where id = $1`, [t.dov]);
    expect(await own(t, t.dov)).toBeNull();
    await adminQuery(`update public.practitioners set active = true where id = $1`, [t.dov]);
    expect(await enable(t, { rev: 2, access: false })).toBe("saved");
    expect(await own(t, t.dov)).toBeNull();
  });
  it("other studios, front desk and signed-out visitors see nothing", async () => {
    const desk = await user();
    await raw(`insert into public.studio_receptionists (studio_id, user_id, display_name, email, active) values ($1,$2,'Desk','d@harness.local',true)`, [t.id, desk]);
    for (const u of [other.ownerUser, desk]) {
      expect(await read(u, t)).toBeNull();
      for (const table of TABLES) expect([table, await count(u, table)]).toEqual([table, 0]);
    }
    for (const role of ["anon", "service_role"]) {
      for (const table of TABLES) expect((await adminQuery(`select has_table_privilege($1, 'public.' || $2, 'select,insert,update,delete') ok`, [role, table])).rows[0].ok).toBe(false);
      const open = (await adminQuery(`select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and (p.proname like '%commission%' or p.proname = 'save_visit_contributions') and has_function_privilege($1, p.oid, 'execute')`, [role])).rows;
      expect(open.map((x) => x.proname)).toEqual(role === "anon" ? [] : ["commission_own_source"]);
      expect((await adminQuery(`select has_sequence_privilege($1, 'public.commission_events_id_seq', 'usage,select,update') ok`, [role])).rows[0].ok).toBe(false);
    }
  });
  it("the inside helpers cannot be called directly", async () => {
    for (const f of [`public.commission_visits('${t.id}', true)`, `public.commission_fingerprint('${t.id}', '[]')`, `public.commission_records('${t.id}', true)`, `public.commission_unlinked('${t.id}', true)`, `public.commission_own_source('${t.id}', '${t.dov}', true)`, `public.commission_owner_actor('${t.id}')`, `public.commission_refusal('${t.id}')`])
      await expect(asUser(t.ownerUser, (q) => q(`select ${f}`))).rejects.toThrow(/permission denied/);
  });
  it("erasing a studio erases its commission records", async () => {
    const gone = await studio();
    await enable(gone);
    await agree(gone, gone.dov, PCT(4000));
    await word(gone.ownerUser, `public.add_commission_adjustment($1,$2,'cad','bonus',100,'2026-03-01','x',null,$3)`, [gone.id, gone.dov, randomUUID()]);
    await finalize(gone, gone.dov, "2026-03-31");
    await adminQuery(`delete from public.studios where id = $1`, [gone.id]);
    for (const table of TABLES) expect((await adminQuery(`select count(*)::int n from public.${table} where studio_id = $1`, [gone.id])).rows[0].n).toBe(0);
  });
});
