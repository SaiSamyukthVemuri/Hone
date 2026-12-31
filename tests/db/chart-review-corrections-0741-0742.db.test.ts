import { readFileSync } from "node:fs";
import { Client } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { closePool, resolveLocalDbUrl } from "./helpers/harness";

afterAll(closePool);

// 0741 and 0742: the shipped files, back and forward, inside one transaction that is rolled back.
function sql(path: string) {
  const script = readFileSync("supabase/" + path, "utf8");
  expect(script.match(/^\s*(?:begin|commit|rollback)\s*;/gim)?.map((s) => s.trim())).toEqual(["begin;", "commit;"]);
  return script.replace(/^begin;$/m, "").replace(/^commit;$/m, "");
}

describe.each([
  ["0741_books_and_commissions_lock_country", "public.studio_payment_trace(uuid)"],
  ["0742_first_owner_accepts_the_agreement", "public.link_invited_membership(uuid,text,public.pending_invitations,text,timestamptz,text,timestamptz,text)"],
])("%s", (name, signature) => {
  it("goes back and forward, stops on any other text, and changes nothing but the body", async () => {
    const up = sql(`migrations/${name}.sql`);
    const down = sql(`rollbacks/${name}.down.sql`);
    const client = new Client({ connectionString: resolveLocalDbUrl() });
    await client.connect();
    const state = async () => (await client.query(
      `select md5(p.prosrc) as body, to_jsonb(p) - 'prosrc' as attributes, obj_description(p.oid, 'pg_proc') as comment
         from pg_proc p where p.oid = $1::regprocedure`, [signature],
    )).rows[0];
    const refused = async (script: string) => {
      await client.query("savepoint refused");
      await expect(client.query(script)).rejects.toThrow("is not the text this file expects to find");
      await client.query("rollback to savepoint refused");
    };
    try {
      await client.query("begin");
      const applied = await state();
      await refused(up);
      await client.query(down);
      const before = await state();
      expect(before.body).not.toBe(applied.body);
      expect({ ...before, body: null }).toEqual({ ...applied, body: null });
      await refused(down);
      await client.query(up);
      expect(await state()).toEqual(applied);
    } finally {
      try { await client.query("rollback"); } finally { await client.end(); }
    }
  });
});

it("a table with money that nobody listed still stops the country change", async () => {
  const client = new Client({ connectionString: resolveLocalDbUrl() });
  await client.connect();
  const trace = async () => (await client.query("select public.studio_payment_trace(gen_random_uuid()) as t")).rows[0].t;
  try {
    await client.query("begin");
    expect(await trace()).toBeNull();
    await client.query("create table public.synthetic_extra_charge (unknown_cents bigint)");
    expect(await trace()).toBe("unlisted_money_table");
  } finally {
    try { await client.query("rollback"); } finally { await client.end(); }
  }
});
