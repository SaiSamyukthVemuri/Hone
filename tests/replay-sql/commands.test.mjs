import { PGlite } from "@electric-sql/pglite";
import { readFileSync as read } from "node:fs";
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
const pg = new PGlite(),
  up = (n) => read("supabase/migrations/" + n + ".sql", "utf8"),
  down = (n) => read("supabase/rollbacks/" + n + ".down.sql", "utf8");
const [studio, actor, client, intake, key] = Array.from({ length: 5 }, () => uuid());
const q = async (s, params = []) => (await pg.query(s, params)).rows[0];
const ledger = "0716_owner_command_receipts",
  mail = "0717_intake_resend_receipts";
await pg.exec(`
create role anon;create role authenticated;create role service_role;
create schema extensions;
create function extensions.digest(text,text) returns bytea language sql as $$select sha256(convert_to($1,'UTF8'))$$;
create table studios(id uuid primary key);insert into studios values('${studio}');
create table practitioners(id uuid primary key,studio_id uuid,active boolean,role text);insert into practitioners values('${actor}','${studio}',true,'owner');
create function public.is_studio_owner(uuid) returns boolean language sql as $$select true$$;
create function public.session_actor_practitioner(uuid) returns uuid language sql as $$select '${actor}'::uuid$$;
create table studio_taxes(id uuid default gen_random_uuid(),studio_id uuid,label text,rate_milli_pct int,effective_from date,created_by_practitioner_id uuid,rate_confirmed_by_practitioner_id uuid,rate_confirmed_at timestamptz);
create table client_intake_forms(id uuid primary key,studio_id uuid,client_id uuid,status text,deleted_at timestamptz,intake_link_send_count integer default 0,intake_link_last_sent_at timestamptz,intake_link_expires_at timestamptz);insert into client_intake_forms(id,studio_id,client_id,status) values('${intake}','${studio}','${client}','in_progress');
create function public.new_client_waitlist_resolve_owner(uuid,uuid) returns table(code text,practitioner_id uuid) language sql as $$select 'ok'::text,'${actor}'::uuid$$;
create function public.new_client_waitlist_entries_stub(int) returns setof int language sql as $$select generate_series(1,$1)$$;
create function public.claim_new_client_waitlist_entries(uuid,uuid,int) returns table(result text,entry_id uuid) language sql as $$select 'claimed'::text,gen_random_uuid() from generate_series(1,$3)$$;
create function public.own_practitioner_in_studio(uuid) returns uuid language sql as $$select '${actor}'::uuid$$;
create function public.set_own_calendar_feed_token_hash(uuid,text) returns uuid language sql as $$select '${actor}'::uuid$$;
create function public.create_recurring_break_rule_and_materialize(uuid,text,integer[],time,time,boolean,uuid,date,uuid) returns uuid language sql as $$select gen_random_uuid()$$;
`);
const tax = up("0442_studio_named_taxes");
const i = tax.indexOf("create function public.create_studio_tax(");
await pg.exec(tax.slice(i, tax.indexOf("$$;", i) + 3));
const original = () => q("select * from create_studio_tax($1,'Test',1000,current_date,true)", [studio]);
assert.notEqual((await original()).studio_tax_id, (await original()).studio_tax_id);
console.log("6237 reproduced duplicate tax IDs");
await pg.exec(up(ledger));
await pg.exec(up(mail));
const save = (n, id = key) =>
  q("select * from create_studio_tax_once($1,'Test',$2,current_date,true,$3)", [studio, n, id]);
assert.deepEqual(await save(1000), await save(1000));
await assert.rejects(save(2000), { code: "HN409" });
await save(1000, uuid());
assert.equal((await q("select count(*)::int n from studio_taxes")).n, 4);
const claim = () =>
  q("select count(*)::int n from claim_new_client_waitlist_entries_once($1,$2,2,$3)", [studio, actor, key]);
assert.equal((await claim()).n, 2);
assert.equal((await claim()).n, 0);
const rotate = () => q("select rotate_own_calendar_feed_token_once($1,repeat('a',64),$2) r", [studio, key]);
assert.equal((await rotate()).r, actor);
assert.equal((await rotate()).r, null);
const create = () =>
  q(
    "select create_recurring_break_rule_once($1,'name',array[1],'10:00','11:00',false,$2,current_date,null,$3) r",
    [studio, actor, key],
  );
assert.equal((await create()).r, "created");
assert.equal((await create()).r, "replayed");
console.log("0716 all four operations passed, same key reused across operations");
const args = [studio, actor, key, client, intake];
const reserve = async () =>
  (await q("select reserve_intake_resend($1,$2,$3,$4,$5,now(),repeat('a',64)) r", args)).r;
const settle = async (d) =>
  (await q("select settle_intake_resend($1,$2,$3,$4,$5,repeat($6,64)) r", [...args, d])).r;
const first = await reserve();
assert.deepEqual(first, await reserve());
assert.equal(await settle("b"), false);
await pg.exec("begin");
assert.equal(await settle("a"), true);
await pg.exec("rollback");
assert.deepEqual(first, await reserve());
assert.equal(await settle("a"), true);
assert.equal(await settle("a"), true);
assert.equal((await reserve()).settled, true);
assert.equal((await q("select intake_link_send_count n from client_intake_forms")).n, 1);
console.log("0717 reserve, digest conflict, interruption, replay passed");
await pg.exec(down(mail));
await pg.exec(down(ledger));
console.log("both rollbacks passed");
await pg.close();
