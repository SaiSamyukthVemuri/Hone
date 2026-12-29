import { PGlite } from "@electric-sql/pglite";
import { readFileSync as read } from "node:fs";
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
const pg = new PGlite(),
  up = (n) => read("supabase/migrations/" + n + ".sql", "utf8"),
  down = (n) => read("supabase/rollbacks/" + n + ".down.sql", "utf8");
const [studio, client, service, key] = Array.from({ length: 4 }, () => uuid());
const q = async (s, params = []) => (await pg.query(s, params)).rows[0];
const proof = "0714_waitlist_proof_receipts",
  hold = "0715_portal_hold_replay";
await pg.exec(`
create role anon;create role authenticated;create role service_role;
create schema extensions;
create function extensions.digest(text,text) returns bytea language sql as $$select sha256(convert_to($1,'UTF8'))$$;
create function extensions.gen_random_bytes(integer) returns bytea language sql as $$select sha256(convert_to(gen_random_uuid()::text,'UTF8'))$$;
create table new_client_waitlist_entries (id uuid,studio_id uuid,email text);
insert into new_client_waitlist_entries values('${client}','${studio}','test@example.test');
create table new_client_waitlist_invitations(id uuid primary key,studio_id uuid,entry_id uuid, token_hash text, expires_at timestamptz,redeemed_at timestamptz,expired_at timestamptz,released_at timestamptz,declined_at timestamptz,proof_challenge_id uuid,proof_challenge_hash text, proof_challenge_expires_at timestamptz,proof_challenge_sent_to_hash text,proof_challenge_attempts integer,proof_capability_hash text,proof_capability_expires_at timestamptz);
insert into new_client_waitlist_invitations(id,studio_id,entry_id,token_hash,expires_at) values(gen_random_uuid(),'${studio}','${client}',encode(extensions.digest(repeat('a',64),'sha256'),'hex'),now()+interval '1 hour');
create table studios(id uuid primary key,timezone text default 'UTC',public_booking_horizon_months int default 3,new_client_admission_mode text default 'open',booking_steps_v6_enabled boolean default true,practitioner_capacity_enabled boolean default true,practitioner_capacity_booking_enabled boolean default true,buffer_minutes int default 0);
insert into studios(id) values ('${studio}');
create table clients(id uuid,studio_id uuid,archived_at timestamptz,awaiting_first_booking boolean);insert into clients values('${client}','${studio}',null,false);
create table services(id uuid, studio_id uuid,active boolean,default_duration_minutes int); insert into services values('${service}','${studio}',true,30);
create table public_booking_holds(id uuid primary key default gen_random_uuid(),studio_id uuid,client_id uuid,service_id uuid,practitioner_id uuid,starts_at timestamptz,ends_at timestamptz,expires_at timestamptz,released_at timestamptz,consumed_at timestamptz);
create function acquire_studio_capacity_lock(uuid) returns boolean language sql as $$select true$$;
create function resolve_public_any_available_practitioner(uuid,uuid,timestamptz,timestamptz) returns uuid language sql as $$select gen_random_uuid()$$;
`);
const extract = (path, signature) => {
  let src = up(path);
  const start = src.indexOf(signature);
  return src.slice(start, src.indexOf("$$;", start) + 3);
};
await pg.exec(
  extract(
    "0192_waitlist_recipient_proof_authority",
    "create or replace function public.begin_waitlist_invitation_proof(",
  ),
);
await pg.exec(extract("0470_booking_steps_and_holds", "create function public.create_public_booking_hold("));
const challenge = (id) => q("select * from begin_waitlist_invitation_proof_once(repeat('a',64),15,$1)", [id]);
await pg.exec(up(proof));
assert.equal((await challenge(key)).result, "challenge_issued");
const again = await challenge(key);
assert.equal(again.result, "challenge_pending");
assert.equal(again.raw_challenge, null);
assert.equal((await challenge(uuid())).result, "challenge_issued");
assert.equal((await challenge(key)).result, "superseded");
console.log("0714 issue / retry / stale passed");
const tomorrow = new Date(Date.now() + 86400000),
  later = new Date(Date.now() + 172800000);
const reserve = (id, t) =>
  q("select * from hold_portal_slot_once($1,$2,$3,$4,$5)", [studio, client, service, t, id]);
const old = () =>
  q("select * from create_public_booking_hold($1,$2,$3,$4,null)", [studio, client, service, tomorrow]);
assert.notEqual((await old()).hold_id, (await old()).hold_id);
console.log("6401 exposed two hold IDs before fix");
await pg.exec(up(hold));
const first = await reserve(key, tomorrow);
assert.equal(first.result, "created");
assert.deepEqual(first, await reserve(key, tomorrow));
await assert.rejects(reserve(key, later), { code: "HN409" });
const next = await reserve(uuid(), later);
assert.equal((await reserve(key, tomorrow)).result, "slot_held");
assert.deepEqual((await pg.query("select id from public_booking_holds where released_at is null")).rows, [
  { id: next.hold_id },
]);
console.log("6401 same key / changed payload / late retry passed");
await pg.exec(down(hold));
await pg.exec(down(proof));
console.log("both rollbacks passed");
await pg.close();
