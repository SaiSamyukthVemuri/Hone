import { PGlite } from "@electric-sql/pglite";
import { readFileSync as read } from "node:fs";
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
const pg = new PGlite(),
  up = (n) => read("supabase/migrations/" + n + ".sql", "utf8"),
  down = (n) => read("supabase/rollbacks/" + n + ".down.sql", "utf8");
const command = up("0213_platform_lead_alerts"),
  a = command.indexOf("create or replace function public.record_platform_demo_request(");
const mig = "0719_demo_request_replay",
  nonce = uuid();
const q = async (s, params = []) => (await pg.query(s, params)).rows[0];
await pg.exec(`
create role anon;create role authenticated;create role service_role;
create schema action_replay_internal;create schema extensions;
create function extensions.digest(text,text) returns bytea language sql as $$select sha256(convert_to($1,'UTF8'))$$;
create table public.demo_requests(id uuid primary key default gen_random_uuid(), created_at timestamptz default now(),name text,email text,practice_name text,location text,practice_type text,practitioner_count text,current_tool text,notes text);
create table public.platform_lead_alerts(id uuid primary key default gen_random_uuid(),lead_kind text,demo_request_id uuid,event_at timestamptz,next_attempt_at timestamptz);
${command.slice(a, command.indexOf("$$;", a) + 3)}
`);
const submit = (id, note = "hello") =>
  q(
    "select * from public.record_platform_demo_request('Demo','hello@example.test',null,null,null,null,null,$1" +
      (id ? ",$2" : "") +
      ")",
    id ? [note, id] : [note],
  );
const totals = () =>
  q(
    "select (select count(*)::int from public.demo_requests) leads,(select count(*)::int from public.platform_lead_alerts) alerts",
  );
await submit();
await submit();
assert.deepEqual(await totals(), { leads: 2, alerts: 2 });
console.log("6601 baseline", await totals());
await pg.exec("truncate public.demo_requests,public.platform_lead_alerts;" + up(mig));
assert.equal((await submit(nonce)).result, "recorded");
assert.equal((await submit(nonce)).result, "duplicate");
await assert.rejects(submit(nonce, "changed"), (e) => e.code === "HN409");
assert.deepEqual(await totals(), { leads: 1, alerts: 1 });
console.log("6601 fixed", await totals());
await submit(uuid());
assert.deepEqual(await totals(), { leads: 2, alerts: 2 });
await pg.exec(down(mig));
assert.deepEqual(await totals(), { leads: 2, alerts: 2 });
console.log("6601 new intent and rollback passed");
await pg.close();
