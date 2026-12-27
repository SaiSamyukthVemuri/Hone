import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { Client } from "pg";
import { afterAll, expect, it } from "vitest";
import { adminTx, closePool, resolveLocalDbUrl } from "./helpers/harness";

afterAll(closePool);

it("defaults a new studio to V6, respects explicit opt-out and never activates universal cards", async () => {
  await adminTx(async (query) => {
    await query("savepoint portal_default_fixture");
    const a = randomUUID();
    const b = randomUUID();
    const result = await query(
      `insert into public.studios (id, name, owner_email, booking_steps_v6_enabled)
       values ($1,'SYNTH-V6-A',$2,default), ($3,'SYNTH-V6-B',$4,false)
       returning id, booking_steps_v6_enabled, booking_all_card_mode, booking_card_policy`,
      [a, `synth-${a}@example.invalid`, b, `synth-${b}@example.invalid`],
    );
    expect(result.rows).toHaveLength(2);
    for (const [id, enabled] of [[a, true], [b, false]] as const) {
      expect(result.rows).toContainEqual({
        id, booking_steps_v6_enabled: enabled, booking_all_card_mode: null, booking_card_policy: "disabled",
      });
    }
    await query("rollback to savepoint portal_default_fixture");
  });
});

// Exercise the shipped SQL inside one rollback-only transaction on the
// disposable harness. Reject unexpected transaction boundaries before DDL.
function sql(path: string) {
  const script = readFileSync("supabase/" + path, "utf8");
  expect(script.match(/^\s*(?:begin|commit|rollback|end transaction)\s*;/gmi)?.map(s => s.trim()))
    .toEqual(["begin;", "commit;"]);
  return script.replace(/^begin;$/m, "").replace(/^commit;$/m, "");
}

it("rehearses the exact 0574 rollback and reapply without changing existing studio settings or access", async () => {
  const priorPolicy = sql("rollbacks/0572_disabled_hold_card_policy.down.sql");
  const down = sql("rollbacks/0574_portal_v6_default.down.sql");
  const up = sql("migrations/0574_portal_v6_default.sql");
  const client = new Client({ connectionString: resolveLocalDbUrl() });
  await client.connect();
  const state = async () => (await client.query(`
    select pg_get_expr(d.adbin,d.adrelid) as default_value, c.relrowsecurity, c.relacl::text, a.attacl::text,
      (select md5(coalesce(string_agg(md5(to_jsonb(s)::text),',' order by s.id),'')) from public.studios s) as rows
    from pg_class c join pg_attribute a on a.attrelid=c.oid
    join pg_attrdef d on (d.adrelid,d.adnum)=(a.attrelid,a.attnum)
    where c.oid='public.studios'::regclass and a.attname='booking_steps_v6_enabled'
  `)).rows[0];
  try {
    await client.query("begin; set local lock_timeout='5s'; lock table public.studios in access exclusive mode");
    const id = randomUUID();
    await client.query("insert into public.studios (id,name,owner_email,booking_steps_v6_enabled) values ($1,'V6 regression',$2,false)", [id, `ga-${id}@example.invalid`]);
    const before = await state();
    expect(before.default_value).toBe("true");
    await client.query(down);
    expect(await state()).toEqual({ ...before, default_value: "false" });
    await client.query("savepoint before_policy_downgrade");
    await client.query(priorPolicy);
    await expect(client.query(up)).rejects.toThrow("Unexpected Portal rollout predecessor");
    await client.query("rollback to savepoint before_policy_downgrade");
    expect(await state()).toEqual({ ...before, default_value: "false" });
    await client.query(up);
    expect(await state()).toEqual(before);
    await expect(client.query(up)).rejects.toThrow("Unexpected Portal rollout predecessor");
  } finally {
    try { await client.query("rollback"); } finally { await client.end(); }
  }
});
