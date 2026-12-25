import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { adminQuery, adminTx, asRole, closePool, seedStudio, verifyAuthUser, type UserQuery } from "./helpers/harness";

afterAll(closePool);

const OPERATOR = randomUUID();
const PRICES = { solo: 5900, studio: 9900 };
const one = async (sql: string, p: unknown[] = []) => (await adminQuery(sql, p)).rows[0];
const server = (sql: string, p: unknown[] = []) => adminTx(async (q) => { await q("set local role service_role"); return (await q(sql, p)).rows; });
const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

async function paidStudio(plan: "solo" | "studio" = "solo") {
  const user = randomUUID();
  await adminQuery("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())", [user, user + "@example.test"]);
  await verifyAuthUser(user);
  const attempt = (await one("select public.claim_hone_signup($1,$2,'Money studio','Test owner','CA') as a", [user, plan])).a.id as string;
  const [customer, subscription] = ["cus_" + user, "sub_" + user];
  expect((await one("select public.apply_hone_billing_invoice($1,$2,$3,$4,$5,$6,$7,'initial_paid',now()) as r", ["evt_" + user, attempt, user, plan, customer, subscription, "in_" + user])).r).toBe("provisioned");
  const studio = (await one("select studio_id from public.hone_signup_attempts where id=$1", [attempt])).studio_id as string;
  return { user, attempt, studio, customer, subscription, invoice: "in_" + user };
}
type Paid = Awaited<ReturnType<typeof paidStudio>>;
const fact = (s: Paid, over: Record<string, unknown> = {}) => ({
  kind: "payment", source_id: s.invoice, attempt_id: s.attempt, invoice_id: s.invoice, currency: "CAD", total_cents: 6195, tax_cents: 295,
  taxes: [{ place: "CA", tax: "GST", cents: 295 }], tax_off: false, paid_until: ago(-30), happened_at: ago(3), ...over,
});
const keep = async (facts: object[], live = false) => (await server("select public.record_hone_money($1,$2) as n", [live, JSON.stringify(facts)]))[0].n as number;
const money = async (s: Paid, live = false) => (await server("select * from public.hone_business_money($1,'2020-01-01') where invoice_id=$2 order by id", [live, s.invoice]));
const compare = async () => (await server("select public.sync_hone_subscription_changes($1) as n", [JSON.stringify(PRICES)]))[0].n as number;
const history = async (s: Paid) => (await adminQuery("select state, plan, price_minor, price_currency, ends_at, changed_at from public.hone_subscription_changes where studio_id=$1 order by id", [s.studio])).rows;

describe("0630: Hone's own money", () => {
  it("a fact that arrives many times, also at the same moment, stands there once", async () => {
    const s = await paidStudio();
    const all = await Promise.all([1, 2, 3, 4].map(() => keep([fact(s), fact(s, { kind: "stripe_fee", source_id: "txn_" + s.user, total_cents: 210, tax_cents: 0, taxes: [] })])));
    expect(all.reduce((sum, n) => sum + n, 0)).toBe(2);
    expect(await keep([fact(s, { total_cents: 1, tax_cents: 0 })])).toBe(0);
    const rows = await money(s);
    expect(rows.map((r) => [r.kind, r.currency, Number(r.total_cents), Number(r.tax_cents), r.studio_id])).toEqual([["payment", "cad", 6195, 295, s.studio], ["stripe_fee", "cad", 210, 0, s.studio]]);
    expect(rows[0].taxes).toEqual([{ place: "CA", tax: "GST", cents: 295 }]);
  });

  it("keeps test money and live money apart, and a tax Stripe does not name stays unknown", async () => {
    const s = await paidStudio();
    await keep([fact(s, { tax_cents: null, taxes: [] })]);
    expect(await money(s, true)).toEqual([]);
    expect((await money(s))[0].tax_cents).toBeNull();
  });

  it("leaves out money of a purchase it does not know, and refuses a fact that cannot be right", async () => {
    const s = await paidStudio();
    expect(await keep([fact(s, { attempt_id: randomUUID() })])).toBe(0);
    for (const wrong of [{ kind: "gift" }, { total_cents: -1 }, { tax_cents: 99999 }, { currency: "dollar" }, { invoice_id: null }]) await expect(keep([fact(s, wrong)]), JSON.stringify(wrong)).rejects.toThrow(/violates/);
    expect(await money(s)).toEqual([]);
  });

  it("a kept fact never changes and never goes, also not for the owner of the tables", async () => {
    const s = await paidStudio();
    await keep([fact(s)]);
    await expect(adminQuery("update public.hone_money_entries set total_minor=1 where invoice_id=$1", [s.invoice])).rejects.toThrow(/hone_business_record_is_final/);
    await expect(adminQuery("delete from public.hone_money_entries where invoice_id=$1", [s.invoice])).rejects.toThrow(/hone_business_record_is_final/);
  });

  it("answers until when a studio has paid, and which invoices had no tax calculation with the last review", async () => {
    const s = await paidStudio();
    await keep([fact(s, { tax_off: true, tax_cents: 0, taxes: [] })]);
    const paid = (await server("select paid_until from public.hone_business_paid_until() where studio_id=$1", [s.studio]))[0].paid_until as Date;
    expect(Math.abs(paid.getTime() - Date.parse(ago(-30)))).toBeLessThan(60_000);
    const open = () => server("select outcome, note, studio_id from public.hone_invoices_without_tax(false) where invoice_id=$1", [s.invoice]);
    expect(await open()).toEqual([{ outcome: null, note: null, studio_id: s.studio }]);
    for (const [outcome, note] of [["needs_correction", "Ask the accountant"], ["corrected", null]]) await server("insert into public.hone_invoice_tax_reviews(invoice_id,outcome,note,actor_user_id) values($1,$2,$3,$4)", [s.invoice, outcome, note, OPERATOR]);
    expect(await open()).toEqual([{ outcome: "corrected", note: null, studio_id: s.studio }]);
  });
});

describe("0630: the history of a subscription", () => {
  it("starts with the first payment, and a comparison without news writes nothing, also twice at once", async () => {
    const s = await paidStudio();
    const paidAt = ago(3);
    await keep([fact(s, { happened_at: paidAt })]);
    await Promise.all([compare(), compare(), compare()]);
    await compare();
    const rows = await history(s);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ state: "active", plan: "solo", price_minor: 5900, price_currency: "usd", ends_at: null });
    expect((rows[0].changed_at as Date).toISOString()).toBe(paidAt);
  });

  it("follows an unpaid renewal, the payment of it, and the end, and an ended one stays ended once", async () => {
    const s = await paidStudio("studio");
    await compare();
    await adminQuery("insert into public.hone_renewal_invoices(invoice_id,attempt_id,failed_at) values($1,$2,now())", ["in_late_" + s.user, s.attempt]);
    await compare();
    await adminQuery("update public.hone_renewal_invoices set paid=true, settled_at=now() where invoice_id=$1", ["in_late_" + s.user]);
    await compare();
    await adminQuery("select public.record_hone_subscription_canceled($1,$2,$3,$4)", [s.subscription, s.customer, s.attempt, s.user]);
    await compare();
    await compare();
    const rows = await history(s);
    expect(rows.map((r) => r.state)).toEqual(["active", "past_due", "active", "ended"]);
    expect(rows.every((r, i) => i === 0 || r.changed_at >= rows[i - 1].changed_at)).toBe(true);
    await expect(adminQuery("delete from public.hone_subscription_changes where studio_id=$1", [s.studio])).rejects.toThrow(/hone_business_record_is_final/);
  });

  it("writes a change of the plan with its price", async () => {
    const s = await paidStudio();
    await compare();
    await adminQuery("update public.hone_signup_attempts set plan='studio' where id=$1", [s.attempt]);
    await compare();
    expect((await history(s)).map((r) => [r.plan, r.price_minor])).toEqual([["solo", 5900], ["studio", 9900]]);
  });
});

describe("0630: people and rights", () => {
  it("counts active places only, with the last use and without a name or an address", async () => {
    const s = await seedStudio("money-people");
    const mine = () => server("select * from public.hone_business_people() where studio_id=$1", [s.studioId]);
    const [row] = await mine();
    expect(Object.keys(row).sort()).toEqual(["id", "joined_at", "last_used_at", "person", "role", "studio_id"]);
    expect(row).toMatchObject({ person: s.userId, role: "owner" });
    await adminQuery("update auth.users set last_sign_in_at='2026-11-05T10:00:00Z' where id=$1", [s.userId]);
    expect(((await mine())[0].last_used_at as Date).toISOString()).toBe("2026-11-05T10:00:00.000Z");
  });

  it("only the server reads and writes, and it cannot write money past the command", async () => {
    const calls = ["record_hone_money(false,'[]')", "sync_hone_subscription_changes('{}')", "hone_business_money(false,now())", "hone_business_paid_until()", "hone_invoices_without_tax(false)", "hone_business_people()",
      "load_hone_sample('[]')", "keep_hone_sample_review('invoice_review','x','{}')", "remove_hone_sample()"];
    const tables = ["hone_money_entries", "hone_money_syncs", "hone_subscription_changes", "hone_invoice_tax_reviews", "hone_tax_registration_reviews", "hone_sample_rows"];
    for (const role of ["anon", "authenticated"] as const) {
      for (const call of calls) await expect(asRole(role, (q) => q("select * from public." + call)), role + " " + call).rejects.toThrow(/permission denied/);
      for (const table of tables) await expect(asRole(role, (q) => q("select * from public." + table)), role + " " + table).rejects.toThrow(/permission denied/);
    }
    for (const call of calls) await asRole("service_role", (q) => q("select * from public." + call));
    await expect(asRole("service_role", (q) => q("select * from public.hone_money_entries"))).rejects.toThrow(/permission denied/);
    for (const table of ["hone_money_syncs", "hone_invoice_tax_reviews", "hone_tax_registration_reviews"]) {
      await expect(asRole("service_role", (q) => q("delete from public." + table)), table).rejects.toThrow(/permission denied/);
    }
    for (const table of ["hone_subscription_changes", "hone_sample_rows"]) await expect(asRole("service_role", (q) => q("delete from public." + table)), table).rejects.toThrow(/permission denied/);
  });
});

describe("0631: the sample", () => {
  const rows = (n: number) => JSON.stringify([{ kind: "studio", id: "s1", body: { name: "Sample " + n } }, { kind: "entry", id: "e1", body: { cents: n } }]);
  const all = () => server("select kind, id, body from public.hone_sample_rows order by kind, id");
  const load = async (n: number) => (await server("select public.load_hone_sample($1) as n", [rows(n)]))[0].n;
  const review = async (kind: string, body: object) => (await server("select public.keep_hone_sample_review($1,'in_1',$2) as r", [kind, JSON.stringify(body)]))[0].r;

  it("loads the same rows again in place of the old ones, keeps a review beside them, and goes without a trace", async () => {
    const real = (await one("select count(*)::int as n from public.hone_money_entries")).n;
    await Promise.all([load(1), load(1), load(1)]);
    expect(await load(2)).toBe(2);
    expect((await all()).map((r) => r.body)).toEqual([{ cents: 2 }, { name: "Sample 2" }]);
    expect([await review("invoice_review", { outcome: "corrected" }), await review("invoice_review", { outcome: "no_correction" })]).toEqual([true, true]);
    expect((await all()).find((r) => r.kind === "invoice_review")!.body).toEqual({ outcome: "no_correction" });
    await expect(review("entry", {})).rejects.toThrow(/not_a_sample_review/);
    expect((await server("select public.remove_hone_sample() as n"))[0].n).toBe(3);
    expect([await all(), await review("invoice_review", {})]).toEqual([[], false]);
    expect((await one("select count(*)::int as n from public.hone_money_entries")).n).toBe(real);
  });
});

describe("0630 and 0631: the way back", () => {
  const text = (path: string) => readFileSync(path, "utf8").replace(/^(begin|commit);$/gm, "");
  const UP = ["supabase/migrations/0630_admin_money_and_periods.sql", "supabase/migrations/0631_admin_sample_rows.sql"].map(text);
  const DOWN = ["supabase/rollbacks/0631_admin_sample_rows.down.sql", "supabase/rollbacks/0630_admin_money_and_periods.down.sql"].map(text);
  const state = async (q: UserQuery) => ({
    commands: (await q("select oid::regprocedure::text as name, md5(pg_get_functiondef(oid)) as body, proacl::text as grants from pg_proc where pronamespace='public'::regnamespace and prokind='f' order by 1")).rows,
    relations: (await q("select relname, relacl::text as grants, relrowsecurity from pg_class where relnamespace='public'::regnamespace order by 1")).rows,
    columns: (await q("select table_name, column_name, data_type, is_nullable, column_default from information_schema.columns where table_schema='public' order by 1,2")).rows,
    rules: (await q("select conrelid::regclass::text as t, conname, pg_get_constraintdef(oid) as rule from pg_constraint where connamespace='public'::regnamespace and conname <> 'hone_sample_rows_kind_check' order by 1,2")).rows,
    triggers: (await q("select tgrelid::regclass::text as t, tgname, pg_get_triggerdef(oid) as def from pg_trigger where not tgisinternal order by 1,2")).rows,
  });
  // Constraint: 0632 widens that one rule and adds one command. Its own test covers both, so they stay out here.
  const run = async (q: UserQuery, files: string[]) => { for (const sql of files) await q(sql); };
  const NEW = /hone_(money|subscription_changes|invoice_tax_reviews|tax_registration_reviews|sample(?!_state)|business|invoices_without_tax)/;

  it("removes only the new objects, and up again gives the same, twice", async () => {
    const undone = new Error("undone");
    await expect(adminTx(async (q) => {
      for (const table of ["hone_invoice_tax_reviews", "hone_tax_registration_reviews", "hone_subscription_changes"]) {
        await q("alter table public." + table + " disable trigger user");
        await q("delete from public." + table + " where true");
        await q("alter table public." + table + " enable trigger user");
      }
      const before = await state(q);
      await run(q, DOWN);
      const down = await state(q);
      const rest = (s: typeof before) => ({
        commands: s.commands.filter((r) => !NEW.test(r.name)), relations: s.relations.filter((r) => !NEW.test(r.relname)), columns: s.columns.filter((r) => !NEW.test(r.table_name)),
        rules: s.rules.filter((r) => !NEW.test(r.t)), triggers: s.triggers.filter((r) => !NEW.test(r.t)),
      });
      expect(down).toEqual(rest(before));
      expect(before.commands.length - down.commands.length).toBe(10);
      await run(q, UP);
      expect(await state(q)).toEqual(before);
      await run(q, DOWN);
      await run(q, UP);
      expect(await state(q)).toEqual(before);
      throw undone;
    })).rejects.toBe(undone);
  });

  it("does not go back while something is on record that Stripe cannot give again", async () => {
    await expect(adminTx(async (q) => {
      await q("insert into public.hone_invoice_tax_reviews(invoice_id,outcome,actor_user_id) values('in_keep','corrected',$1)", [OPERATOR]);
      await q(DOWN[1]!);
    })).rejects.toThrow(/reviews or ended subscriptions are on record/);
  });
});
