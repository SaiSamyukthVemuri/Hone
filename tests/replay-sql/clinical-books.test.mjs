import { PGlite } from "@electric-sql/pglite";
import { readFileSync as read } from "node:fs";
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
const pg = new PGlite(),
  up = (n) => read("supabase/migrations/" + n + ".sql", "utf8"),
  down = (n) => read("supabase/rollbacks/" + n + ".down.sql", "utf8");
const [actor, studio, session, client, block, key] = Array.from({ length: 6 }, () => uuid());
const q = async (s, params = []) => (await pg.query(s, params)).rows[0];
const pass = "0712_clinical_pass_receipts",
  books = "0713_books_import_audit_once";
await pg.exec(`
create role anon;create role authenticated;create role service_role;
create schema books_internal;create schema auth;
create function auth.uid() returns uuid language sql as $$select '${actor}'::uuid$$;
create table studios(id uuid primary key);insert into studios values('${studio}');
create table practitioners(studio_id uuid,user_id uuid,active boolean);insert into practitioners values('${studio}','${actor}',true);
alter table practitioners add column id uuid default gen_random_uuid();
create table clients(id uuid,studio_id uuid);insert into clients values('${client}','${studio}');
create table client_clinical_notes(id uuid primary key,studio_id uuid,client_id uuid,practitioner_id uuid,kind text,body text,areas text[],occurred_at timestamptz,created_at timestamptz default now(),supersedes_note_id uuid);
create table sessions(id uuid,studio_id uuid,client_id uuid);insert into sessions values('${session}','${studio}','${client}');
create table laser_entries(id uuid default gen_random_uuid(),session_id uuid,zone text,session_number integer,equipment_params jsonb,observation_notes text);
create table practice_finance_audit(studio_id uuid,entity_id uuid,entity text,action text);
create function assert_session_writable(uuid,uuid) returns uuid language sql as $$select '${studio}'::uuid$$;
create function assert_block_in_session(uuid,uuid,uuid) returns boolean language sql as $$select true$$;
create table electrolysis(id uuid default gen_random_uuid());
create function write_electrolysis_entry(uuid,uuid,uuid,text,text[],text,uuid,text,numeric,numeric,integer,numeric,text,jsonb,text,integer,integer,text,text,integer,numeric,integer,integer,numeric,numeric) returns uuid language sql as $$insert into public.electrolysis default values returning id$$;
`);
await pg.exec(up(pass));
await pg.exec(up(books));
const note = (body) =>
  q("select add_client_clinical_note($1,'general',$2,null,null,null,null,$3) id", [client, body, key]);
assert.deepEqual(await note("A"), await note("A"));
await assert.rejects(note("B"), { code: "HN409" });
assert.equal((await q("select count(*)::int n from client_clinical_notes")).n, 1);
console.log("clinical note retry and conflict passed");
for (const kind of ["laser", "electrolysis"]) {
  const invoke = (submission, zone = "test") =>
    kind === "laser"
      ? q("select create_laser_entry($1,$2,$3,1,$4,null) id", [
          session,
          client,
          zone,
          JSON.stringify({ _submission_id: submission }),
        ])
      : q(
          "select entry_id id from add_electrolysis_pass($1,$2,$3,$4,$5," +
            Array(21).fill("null").join(",") +
            ")",
          [session, client, block, JSON.stringify({ _submission_id: submission }), zone],
        );
  await pg.exec("begin");
  await invoke(key);
  await pg.exec("rollback");
  const first = await invoke(key);
  assert.deepEqual(first, await invoke(key));
  await assert.rejects(invoke(key, "different"), { code: "HN409" });
  assert.notDeepEqual(first, await invoke(uuid()));
  console.log(kind, "rollback, retry, conflict, repeat passed");
}
for (const t of ["laser_entries", "electrolysis"])
  assert.equal((await q("select count(*)::int n from " + t)).n, 2);
assert.equal((await q("select count(*)::int n from clinical_pass_receipts")).n, 4);
for (const entity of [key, key, uuid()])
  await q("insert into practice_finance_audit values($1,$2,'import_batch','import')", [studio, entity]);
assert.equal((await q("select count(*)::int n from practice_finance_audit")).n, 2);
console.log("books import replay passed");
await pg.exec(down(books));
await pg.exec(down(pass));
console.log("both rollbacks passed");
await pg.close();
