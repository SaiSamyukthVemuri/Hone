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
// Keep the actual 0223 single-group command. Its scope and capture helpers
// stand in for the catalogue and chart rows in the native database suite.
const machines = up("0223_machine_inventory_and_setup_readings");
const groupStart = machines.indexOf("create or replace function public.record_treatment_setup_group(");
const groupSql = machines.slice(groupStart, machines.indexOf("$$;", groupStart) + 3);
const receipts = "0726_single_group_receipts";
await pg.exec(`
create table captures (group_key text primary key, reading_count integer);
create function public.assert_setup_scope(uuid,uuid,uuid,uuid,
  out o_studio uuid, out o_practitioner uuid, out o_profile_id text, out o_profile_version integer, out o_installed_options text[])
  language sql as $$select '${studio}'::uuid,'${actor}'::uuid,'fixture',1,'{}'::text[]$$;
create function public.mint_setup_group_keys(uuid,integer) returns text[]
  language sql as $$select array[gen_random_uuid()::text]$$;
create function public.record_setup_group_in_scope(uuid,uuid,uuid,uuid,text,integer,text[],text,text,smallint[],jsonb,uuid,text[],boolean)
  returns integer language sql as $$insert into public.captures values($9,jsonb_array_length($11)) returning reading_count$$;
${groupSql}
`);
const group = (request, value = 12) => q(
  `select public.record_treatment_setup_group${request ? "_once" : ""}(
    $1,$2,'test',null,array[1]::smallint[],$3::jsonb,$4,$5,'group'${request ? ",$6" : ""}) n`,
  [client, studio, JSON.stringify([{ value }]), actor, intake, ...(request ? [request] : [])],
);
const count = async () => (await q("select count(*)::int n from captures")).n;
await group();
await group();
assert.equal(await count(), 2);
console.log("7217 reproduced two captures from one group request");
await pg.exec(up(receipts));
await pg.exec("begin");
await group(key);
await pg.exec("rollback");
assert.equal(await count(), 2);
assert.equal((await group(key)).n, 1);
assert.equal((await group(key)).n, 1);
await assert.rejects(group(key, 13), { code: "HN409" });
assert.equal(await count(), 3);
await group(uuid());
assert.equal(await count(), 4);
await pg.exec(down(receipts));
assert.equal(await count(), 4);
console.log("7217 verified one group after rollback and retries, conflict and deliberate repeat");
const photos = "0727_photo_upload_receipts";
const oldPhoto = uuid();
await pg.exec(`
create table public.clients(id uuid primary key,studio_id uuid);
insert into public.clients values ('${client}','${studio}');
create table public.treatment_images(
  id uuid primary key, studio_id uuid, client_id uuid, uploaded_by uuid, session_id uuid,
  session_block_id uuid, storage_path text, deleted_at timestamptz, capture_stage text
);
insert into public.treatment_images(id,studio_id,client_id,uploaded_by) values ('${oldPhoto}','${studio}','${client}','${actor}');
${up(photos)}
set role authenticated;
`);
const reservePhoto = async (id = key, digest = "a", who = actor, session = null) =>
  (await q("select public.reserve_treatment_image_upload($1,$2,$3,$4,$5,null,repeat($6,64)) receipt",
    [studio, who, id, client, session, digest])).receipt;
await assert.rejects(reservePhoto(), { code: "42501" });
await pg.exec("set role service_role");
await assert.rejects(reservePhoto(key, "a", uuid()), { code: "42501" });
const empty = { bound: true, existing: null };
assert.deepEqual(await reservePhoto(), empty);
assert.deepEqual(await reservePhoto(), empty);
await assert.rejects(reservePhoto(key, "b"), { code: "HN409" });
await assert.rejects(reservePhoto(key, "a", actor, uuid()), { code: "HN409" });
await pg.exec(`reset role;
  insert into public.treatment_images(id,studio_id,client_id,uploaded_by) values ('${key}','${studio}','${client}','${actor}');
  set role service_role;`);
assert.equal((await reservePhoto()).existing.uploaded_by, actor);
assert.equal((await reservePhoto(oldPhoto)).bound, false);
await assert.rejects(reservePhoto(key, "b"), { code: "HN409" });
await pg.exec("reset role");
assert.equal((await q("select count(*)::int n from action_replay_internal.photo_uploads")).n, 1);
await pg.exec(down(photos));
assert.equal((await q("select count(*)::int n from treatment_images")).n, 2);
console.log("7310 and 7410 photo binding, interrupted save, different file, legacy item and rollback passed");
await pg.exec(down(mail));
await pg.exec(down(ledger));
console.log("command rollbacks passed");
await pg.close();
