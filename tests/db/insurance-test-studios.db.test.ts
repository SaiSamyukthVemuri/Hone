import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { splitVisit, type Claim, type InsurancePayment } from "@/lib/insurance/claims";
import { visitStatus, type VisitFact } from "@/lib/insurance/status";
import { asUser, closePool, resolveLocalDbUrl } from "./helpers/harness";
import { on } from "./helpers/insurance";

let us: string, ca: string;
const owner = randomUUID(), member = randomUUID();
const pool = new Pool({ connectionString: resolveLocalDbUrl(), max: 1 });
beforeAll(async () => {
  for (const id of [owner, member]) await pool.query(`insert into auth.users (id, email) values ($1, $2)`, [id, `${id}@harness.local`]);
  await pool.query(`set hone.throwaway_database = 'yes'`);
  await pool.query(readFileSync("scripts/ops/insurance-test-studios.sql", "utf8"));
  const make = async (country: string) => (await pool.query(`select pg_temp.insurance_test_studio($1, $2, $3) as id`, [country, `${owner}@harness.local`, `${member}@harness.local`])).rows[0].id as string;
  us = await make("US"); ca = await make("CA");
}, 60_000);
afterAll(async () => { await pool.query(`select pg_temp.remove_insurance_test_studios()`); await pool.end(); await closePool(); });

const mine = async <T>(sql: string, params: unknown[]) => (await asUser(owner, (q) => q(sql, params))).rows as T[];

describe("the made-up insurance practices (scripts/ops/insurance-test-studios.sql)", () => {
  it("leaves insurance off in the US practice, with the details a claim needs already filled in", async () => {
    expect(await mine(`select enabled, practice ? 'npi' as npi, jsonb_array_length(codes) as codes from public.insurance_settings where studio_id = $1`, [us])).toEqual([{ enabled: false, npi: true, codes: 1 }]);
    expect(await mine(`select * from public.insurance_access($1)`, [us])).toEqual([{ available: true, enabled: false, role: null }]);
  });
  it("shows one claim in each situation in the Canadian practice", async () => {
    const claims = await mine<Claim & { name: string }>(`select c.*, k.name from public.insurance_claims c join public.clients k on k.id = c.client_id where c.studio_id = $1 order by c.number`, [ca]);
    const payments = await mine<InsurancePayment>(`select * from public.insurance_payments where studio_id = $1`, [ca]);
    const out = [];
    for (const c of claims) {
      const p = (await pool.query(`select total_cents, confirmed_cents, outstanding_cents from public.visit_payment_position($1,$2)`, [ca, c.appointment_id])).rows[0];
      const s = splitVisit([c], payments.filter((x) => x.claim_id === c.id), p ? { total: p.total_cents, received: p.confirmed_cents, open: p.outstanding_cents } : { total: null, received: 0, open: 0 });
      out.push([c.name, c.status, s.client, s.insurer, s.writtenOff, s.waiting, s.unassigned, s.credit]);
    }
    expect(out).toEqual([
      ["Ana Sample", "answered", 3000, 15000, 2000, 0, 0, 0], ["Bea Sample", "submitted", 3000, 0, 0, 17000, 0, 0], ["Cal Sample", "answered", 5000, 15000, 0, 0, 10000, 0],
      ["Dee Sample", "denied", 3000, 0, 0, 0, 17000, 0], ["Eli Sample", "answered", 3000, 17000, 0, 0, 0, 5000], ["Fay Sample", "draft", 0, 0, 0, 20000, 0, 0],
    ]);
  });
  it("shows a different word on each upcoming visit", async () => {
    const [{ f }] = await mine<{ f: VisitFact[] }>(`select public.insurance_visit_facts($1, $2, $3) as f`, [ca, on(0), on(5)]);
    expect(f.map((v) => visitStatus(v).word).sort()).toEqual(["Check", "Missing", "Verified"]);
  });
  it("goes away completely with its own command, touches no other studio, and can be made again", async () => {
    const tables = (await pool.query(`select c.table_name as t from information_schema.columns c join information_schema.tables b using (table_schema, table_name) where c.table_schema = 'public' and c.column_name = 'studio_id' and c.udt_name = 'uuid' and b.table_type = 'BASE TABLE'`)).rows.map((r) => r.t as string);
    const count = async (where: string) => (await pool.query(tables.map((t) => `select '${t}' as t, count(*)::int as n from public."${t}" where studio_id ${where} ($1, $2)`).join(" union all "), [us, ca])).rows.filter((r) => r.n > 0);
    const others = await count("not in");
    expect((await count("in")).length).toBeGreaterThan(15);
    expect((await pool.query(`select pg_temp.remove_insurance_test_studios() as r`)).rows[0].r).toBe("2 removed");
    expect(await count("in")).toEqual([]);
    expect(await count("not in")).toEqual(others);
    expect((await pool.query(`select pg_temp.remove_insurance_test_studios() as r`)).rows[0].r).toBe("nothing to remove");
    us = (await pool.query(`select pg_temp.insurance_test_studio('US', $1) as id`, [`${owner}@harness.local`])).rows[0].id;
  }, 30_000);
});
