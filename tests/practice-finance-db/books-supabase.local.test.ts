// Local Supabase stack with all migrations. Exercises PostgREST and receipt storage.
// Skipped unless PF_SUPABASE=1. Every URL is loopback; the keys are the public local demo keys.
import { createHmac, randomUUID } from "node:crypto";

import { createClient } from "@supabase/supabase-js";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const ON = process.env.PF_SUPABASE === "1";
const API = "http://127.0.0.1:54321";
const DB = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const SECRET = "super-secret-jwt-token-with-at-least-32-characters-long";
const ANON = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0";
const SERVICE = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU";

const b64 = (v: object | Buffer) => (Buffer.isBuffer(v) ? v : Buffer.from(JSON.stringify(v))).toString("base64url");
function jwt(sub: string): string {
  const head = b64({ alg: "HS256", typ: "JWT" });
  const body = b64({ sub, role: "authenticated", aud: "authenticated", iss: "supabase-demo", exp: Math.floor(Date.now() / 1000) + 3600 });
  return `${head}.${body}.${b64(createHmac("sha256", SECRET).update(`${head}.${body}`).digest())}`;
}
const JPEG = Buffer.from("ffd8ffe000104a46494600010100000100010000ffd9", "hex");

describe.skipIf(!ON)("Books on a local Supabase stack: RLS through the API and the receipt bucket", () => {
  const db = new Client({ connectionString: DB });
  type Who = { studio: string; user: string; practitioner: string; token: string };
  const w: Record<"ownerCad" | "ownerUsd" | "staffCad", Who> = {} as never;

  async function user(email: string): Promise<string> {
    const r = await fetch(`${API}/auth/v1/admin/users`, { method: "POST", headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, "Content-Type": "application/json" }, body: JSON.stringify({ email, email_confirm: true }) });
    if (!r.ok) throw new Error(`createUser ${r.status} ${await r.text()}`);
    return ((await r.json()) as { id: string }).id;
  }
  async function studio(country: "CA" | "US", currency: string, run: string): Promise<string> {
    const id = randomUUID();
    await db.query("insert into public.studios (id, name, owner_email, slug, timezone) values ($1, $2, $3, $4, $5)", [id, `Synthetic ${currency} ${run}`, `owner-${currency}-${run}@harness.local`, `pf-${currency.toLowerCase()}-${run}`, country === "CA" ? "America/Toronto" : "America/Los_Angeles"]);
    await db.query("insert into public.studio_payment_jurisdictions (studio_id, payment_country, payment_currency, source, verification_reference) values ($1, $2, $3, 'operator', 'synthetic books test')", [id, country, currency.toLowerCase()]);
    return id;
  }
  async function member(studioId: string, role: "owner" | "practitioner", email: string): Promise<Who> {
    const u = await user(email);
    const p = await db.query("insert into public.practitioners (studio_id, user_id, display_name, email, role, active, terms_accepted_at, terms_version, privacy_accepted_at, privacy_version) values ($1, $2, $3, $4, $5, true, now(), '2026-05-22', now(), '2026-05-22') returning id", [studioId, u, `Synthetic ${role}`, email, role]);
    return { studio: studioId, user: u, practitioner: p.rows[0].id as string, token: jwt(u) };
  }
  const rest = (who: Who | null, path: string, init: RequestInit = {}) => fetch(`${API}/rest/v1/${path}`, { ...init, headers: { apikey: ANON, Authorization: `Bearer ${who ? who.token : ANON}`, "Content-Type": "application/json", Prefer: "return=representation", ...(init.headers ?? {}) } });
  const upload = (who: Who | null, key: string, body: Buffer = JPEG, type = "image/jpeg") => fetch(`${API}/storage/v1/object/practice-receipts/${key}`, { method: "POST", headers: { apikey: ANON, Authorization: `Bearer ${who ? who.token : ANON}`, "Content-Type": type, "x-upsert": "false" }, body: new Uint8Array(body) });
  const download = (who: Who | null, key: string) => fetch(`${API}/storage/v1/object/authenticated/practice-receipts/${key}`, { headers: { apikey: ANON, Authorization: `Bearer ${who ? who.token : ANON}` } });
  const remove = (who: Who, key: string) => fetch(`${API}/storage/v1/object/practice-receipts`, { method: "DELETE", headers: { apikey: ANON, Authorization: `Bearer ${who.token}`, "Content-Type": "application/json" }, body: JSON.stringify({ prefixes: [key] }) });
  const exists = async (key: string) => (await db.query("select 1 from storage.objects where bucket_id = 'practice-receipts' and name = $1", [key])).rowCount === 1;
  const expenseRow = (who: Who, over: Record<string, unknown> = {}) => ({ studio_id: who.studio, client_request_id: randomUUID(), incurred_on: "2026-11-03", category_key: "insurance", total_cents: 8500, tax_cents: 0, tax_recoverable: false, currency: "CAD", payment_method: "card", created_by: who.practitioner, ...over });

  beforeAll(async () => {
    await db.connect();
    const run = randomUUID().slice(0, 8);
    const cad = await studio("CA", "CAD", run);
    const usd = await studio("US", "USD", run);
    w.ownerCad = await member(cad, "owner", `pf-owner-cad-${run}@harness.local`);
    w.ownerUsd = await member(usd, "owner", `pf-owner-usd-${run}@harness.local`);
    w.staffCad = await member(cad, "practitioner", `pf-staff-cad-${run}@harness.local`);
  });
  afterAll(async () => { await db.end(); });

  it("runs on the full Hone schema with both Books migrations applied", async () => {
    const versions = ["0569", "0570"];
    const applied = await db.query(
      "select version from supabase_migrations.schema_migrations where version = any($1) order by version", [versions],
    );
    expect(applied.rows.map((r) => r.version)).toEqual(versions);
    // Later releases also add practice_* tables. Verify the ones these two migrations own.
    const tables = [
      "practice_budgets", "practice_expense_categories", "practice_expense_events", "practice_expense_receipts",
      "practice_expenses", "practice_external_income", "practice_finance_audit", "practice_finance_settings",
      "practice_import_batches", "practice_recurring_expenses",
    ];
    const present = await db.query(
      "select tablename from pg_tables where schemaname = 'public' and tablename = any($1)", [tables],
    );
    expect(present.rows.map((r) => r.tablename).sort()).toEqual(tables);
  });

  it("every Books reader works on the real schema as the owner, and the whole page's data loads", async () => {
    const repo = await import("@/lib/practice-finance/repository");
    const client = createClient(API, ANON, { global: { headers: { Authorization: `Bearer ${w.ownerCad.token}` } }, auth: { persistSession: false } });
    const studioRow = (await db.query("select * from public.studios where id = $1", [w.ownerCad.studio])).rows[0];
    const practitioner = (await db.query("select * from public.practitioners where id = $1", [w.ownerCad.practitioner])).rows[0];
    expect(await repo.readCategories(client, w.ownerCad.studio)).not.toBeNull();
    expect(await repo.readExpenses(client, w.ownerCad.studio, "2025-01-01", "2026-12-31")).not.toBeNull();
    expect(await repo.readIncome(client, w.ownerCad.studio, "2025-01-01")).not.toBeNull();
    expect(await repo.readBudgets(client, w.ownerCad.studio)).not.toBeNull();
    expect(await repo.readInbox(client, w.ownerCad.studio)).not.toBeNull();
    expect(await repo.readImportBatches(client, w.ownerCad.studio)).not.toBeNull();
    const periods = await repo.readTaxPeriods(client, w.ownerCad.studio, "America/Toronto");
    expect(periods).toEqual([]);
    expect(periods?.find((p) => p.starts <= "2026-03-01")?.registered ?? null).toBeNull();
    expect((await repo.readActivity(client, w.ownerCad.studio, "America/Toronto", "2025-01-01", {})).status).toBe("available");
    const loaded = await repo.loadPracticeFinance({ practitioner, studio: studioRow }, { country: "CA", currency: "CAD" }, 12, client);
    expect(loaded).toMatchObject({ access: "granted", ok: true, data: { studio: { currency: "CAD", country: "CA", taxRegistered: null } } });
  });

  it("the owner writes and reads their own books through the API; nobody else does", async () => {
    const mine = await rest(w.ownerCad, "practice_expenses", { method: "POST", body: JSON.stringify(expenseRow(w.ownerCad)) });
    expect(mine.status).toBe(201);
    const id = ((await mine.json()) as Array<{ id: string }>)[0]!.id;
    expect(((await (await rest(w.ownerCad, `practice_expenses?id=eq.${id}`)).json()) as unknown[]).length).toBe(1);
    expect(((await (await rest(w.ownerUsd, `practice_expenses?id=eq.${id}`)).json()) as unknown[]).length).toBe(0);
    expect(((await (await rest(w.staffCad, `practice_expenses?id=eq.${id}`)).json()) as unknown[]).length).toBe(0);
    const anon = await rest(null, `practice_expenses?id=eq.${id}`);
    expect(anon.ok ? ((await anon.json()) as unknown[]).length : 0).toBe(0);
    expect((await rest(w.ownerUsd, "practice_expenses", { method: "POST", body: JSON.stringify(expenseRow(w.ownerCad, { created_by: w.ownerUsd.practitioner })) })).ok).toBe(false);
    expect((await rest(w.staffCad, "practice_expenses", { method: "POST", body: JSON.stringify(expenseRow(w.ownerCad, { created_by: w.staffCad.practitioner })) })).ok).toBe(false);
    const patched = await rest(w.ownerUsd, `practice_expenses?id=eq.${id}`, { method: "PATCH", body: JSON.stringify({ total_cents: 1 }) });
    expect(((await patched.json()) as unknown[]).length).toBe(0);
  });

  it("income, categories, budgets, import batches and the audit log are owner-only too", async () => {
    const inc = await rest(w.ownerUsd, "practice_external_income", { method: "POST", body: JSON.stringify({ studio_id: w.ownerUsd.studio, client_request_id: randomUUID(), received_on: "2026-11-02", category_key: "retail", amount_cents: 9761, tax_cents: 0, currency: "USD", created_by: w.ownerUsd.practitioner }) });
    expect(inc.status).toBe(201);
    for (const table of ["practice_external_income", "practice_expense_categories", "practice_budgets", "practice_import_batches", "practice_finance_audit", "practice_finance_settings"]) {
      const seen = (await (await rest(w.ownerCad, `${table}?studio_id=eq.${w.ownerUsd.studio}`)).json()) as unknown[];
      expect(seen, table).toEqual([]);
      const staff = (await (await rest(w.staffCad, `${table}?studio_id=eq.${w.staffCad.studio}`)).json()) as unknown[];
      expect(staff, table).toEqual([]);
    }
    const audit = await rest(w.ownerCad, "practice_finance_audit", { method: "POST", body: JSON.stringify({ studio_id: w.ownerCad.studio, actor_id: w.ownerUsd.practitioner, entity: "budget", action: "save" }) });
    expect(audit.ok).toBe(false);
  });

  it("refunds, foreign originals and the currency guard hold on the full schema", async () => {
    const refund = await rest(w.ownerCad, "practice_expenses", { method: "POST", body: JSON.stringify(expenseRow(w.ownerCad, { total_cents: -4520, tax_cents: -520, tax_recoverable: true })) });
    expect(refund.status).toBe(201);
    const foreign = await rest(w.ownerCad, "practice_expenses", { method: "POST", body: JSON.stringify(expenseRow(w.ownerCad, { total_cents: 30142, original_currency: "USD", original_amount_cents: 21570 })) });
    expect(foreign.status).toBe(201);
    const usd = await rest(w.ownerCad, "practice_expenses", { method: "POST", body: JSON.stringify(expenseRow(w.ownerCad, { currency: "USD", total_cents: 2900 })) });
    const id = ((await usd.json()) as Array<{ id: string }>)[0]!.id;
    const silent = await rest(w.ownerCad, `practice_expenses?id=eq.${id}`, { method: "PATCH", body: JSON.stringify({ currency: "CAD", total_cents: 3912 }) });
    expect(silent.ok).toBe(false);
    const kept = await rest(w.ownerCad, `practice_expenses?id=eq.${id}`, { method: "PATCH", body: JSON.stringify({ currency: "CAD", total_cents: 3912, original_currency: "USD", original_amount_cents: 2900 }) });
    expect(((await kept.json()) as Array<{ currency: string }>)[0]!.currency).toBe("CAD");
  });

  it("receipts: the owner stores and reads files under their studio's folder only", async () => {
    const key = `${w.ownerCad.studio}/${randomUUID()}.jpg`;
    expect((await upload(w.ownerCad, key)).ok).toBe(true);
    expect(await exists(key)).toBe(true);
    expect((await download(w.ownerCad, key)).ok).toBe(true);
    expect((await download(w.ownerUsd, key)).ok).toBe(false);
    expect((await download(w.staffCad, key)).ok).toBe(false);
    expect((await download(null, key)).ok).toBe(false);
    expect((await fetch(`${API}/storage/v1/object/public/practice-receipts/${key}`)).ok).toBe(false);
  });

  it("receipts: nobody writes into another studio's folder, and staff and anonymous users write nothing", async () => {
    expect((await upload(w.ownerUsd, `${w.ownerCad.studio}/${randomUUID()}.jpg`)).ok).toBe(false);
    expect((await upload(w.staffCad, `${w.staffCad.studio}/${randomUUID()}.jpg`)).ok).toBe(false);
    expect((await upload(null, `${w.ownerCad.studio}/${randomUUID()}.jpg`)).ok).toBe(false);
    expect((await upload(w.ownerCad, `${w.ownerCad.studio}/nested/${randomUUID()}.jpg`)).ok).toBe(false);
    expect((await upload(w.ownerCad, `${w.ownerCad.studio}/invalid.jpg`)).ok).toBe(false);
    const odd = await upload(w.ownerCad, `not-a-studio/${randomUUID()}.jpg`);
    expect(odd.ok).toBe(false);
    expect(await odd.text()).toMatch(/row-level security/);
  });

  it("receipts: the bucket refuses other file types and over-size files", async () => {
    expect((await upload(w.ownerCad, `${w.ownerCad.studio}/${randomUUID()}.txt`, Buffer.from("hello"), "text/plain")).ok).toBe(false);
    expect((await upload(w.ownerCad, `${w.ownerCad.studio}/${randomUUID()}.jpg`, Buffer.alloc(10 * 1024 * 1024 + 1), "image/jpeg")).ok).toBe(false);
  });

  it("receipts: only the owner can delete, and a delete removes the stored object", async () => {
    const key = `${w.ownerCad.studio}/${randomUUID()}.jpg`;
    expect((await upload(w.ownerCad, key)).ok).toBe(true);
    await remove(w.ownerUsd, key);
    await remove(w.staffCad, key);
    expect(await exists(key)).toBe(true);
    expect((await remove(w.ownerCad, key)).ok).toBe(true);
    expect(await exists(key)).toBe(false);
  });
});
