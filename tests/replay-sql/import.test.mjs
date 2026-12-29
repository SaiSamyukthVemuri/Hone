import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";

test("6901–6906 a failed import has no partial clients, a committed import returns one receipt", async (t) => {
  const pg = new PGlite();
  t.after(() => pg.close());
  const sql = (name) => readFileSync("supabase/" + name + ".sql", "utf8");
  const original = sql("migrations/0089_imported_treatment_memory");
  const table = (name) =>
    original.match(new RegExp("create table if not exists public\\." + name + " \\([\\s\\S]+?\\n\\);"))[0];
  const [user, studio, actor, batch, client] = Array.from({ length: 5 }, () => randomUUID());
  await pg.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql as $$select '${user}'::uuid$$;
    create table public.studios(id uuid primary key);
    create table public.practitioners(id uuid,studio_id uuid,user_id uuid,active boolean,role text);
    create table public.clients(id uuid primary key,studio_id uuid,created_by uuid,name text,phone text,email text,
      pronouns text,date_of_birth date,address text,emergency_contact_name text,emergency_contact_phone text,allergies text,notes text);
    create function public.is_studio_owner(uuid) returns boolean language sql as $$select $1='${studio}'::uuid$$;
    insert into auth.users values ('${user}');
    insert into public.studios values ('${studio}');
    insert into public.practitioners values ('${actor}','${studio}','${user}',true,'owner');
    ${table("import_batches")}
    ${table("imported_treatment_memories")}
    alter table imported_treatment_memories add constraint test_write check(imported_note <> 'fail');
    create function test_complete() returns trigger language plpgsql as $$
    begin
      if current_setting('test.block', true) = 'zero' then return null; end if;
      if current_setting('test.block', true) = 'error' then raise exception 'test interruption'; end if;
      return new;
    end; $$;
    create trigger test_complete before update on import_batches for each row execute function test_complete();
    ${sql("migrations/0725_atomic_quick_import")}
    grant usage on schema auth to authenticated;
    grant select,insert,update on all tables in schema public to authenticated;
    set role authenticated;
  `);
  const run = async (note = "ok", digest = "a", who = actor) =>
    (
      await pg.query(
        "select public.commit_quick_import_once($1,$2,$3,repeat($4,64),'paper_card',1,0,$5,$6) receipt",
        [
          studio,
          who,
          batch,
          digest,
          JSON.stringify(note ? [{ id: client, name: "Synthetic", position: 0 }] : []),
          JSON.stringify(note ? [{ client_id: client, source_type: "paper_card", imported_note: note }] : []),
        ],
      )
    ).rows[0].receipt;
  const counts = async () =>
    (
      await pg.query(`select
    (select count(*)::int from clients) clients,
    (select count(*)::int from imported_treatment_memories) memories,
    (select count(*)::int from import_batches) batches,
    (select count(*)::int from import_batches where completed_at is null) incomplete`)
    ).rows[0];
  const empty = { clients: 0, memories: 0, batches: 0, incomplete: 0 };
  await assert.rejects(run("ok", "a", randomUUID()), { code: "42501" });
  for (let i = 0; i < 2; i++) {
    await assert.rejects(run("fail"), { code: "23514" });
    assert.deepEqual(await counts(), empty);
  }
  for (const mode of ["zero", "error"]) {
    await pg.exec("set test.block='" + mode + "'");
    await assert.rejects(run(), { code: "P0001" });
    assert.deepEqual(await counts(), empty);
  }
  await pg.exec("set test.block='off'");
  const receipt = await run();
  assert.deepEqual(receipt, { positions: [0], warnings: 0, memories: 1 });
  assert.deepEqual(await run(), receipt);
  assert.deepEqual(await run(""), receipt);
  await assert.rejects(run("changed", "b"), { code: "HN409" });
  const one = { clients: 1, memories: 1, batches: 1, incomplete: 0 };
  assert.deepEqual(await counts(), one);
  await pg.exec("reset role;" + sql("rollbacks/0725_atomic_quick_import.down"));
  assert.deepEqual(await counts(), one);
});
