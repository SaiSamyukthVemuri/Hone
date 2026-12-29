import { PGlite } from "@electric-sql/pglite";
import { readFileSync as read } from "node:fs";
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
const pg = new PGlite(),
  up = (n) => read("supabase/migrations/" + n + ".sql", "utf8"),
  down = (n) => read("supabase/rollbacks/" + n + ".down.sql", "utf8");
const [studio, actor, appt, key, pay, ref] = Array.from({ length: 6 }, () => uuid());
const q = async (s, params = []) => (await pg.query(s, params)).rows[0];
const mig = "0718_visit_replay_payload";
const body = (file, fn) => {
  const src = up(file),
    start = src.indexOf(fn);
  assert.ok(start > 0);
  return src.slice(start, src.indexOf("$$;", start) + 3);
};
await pg.exec(`
create role anon;create role authenticated;create role service_role;
create table public.visit_bills(id uuid);
create table public.appointments(id uuid, studio_id uuid);
insert into public.appointments values ('${appt}','${studio}');
create table public.visit_external_payments(id uuid, studio_id uuid, appointment_id uuid, amount_cents int, method text, state text, submission_id uuid, recorded_by_practitioner_id uuid, note text);
insert into public.visit_external_payments values ('${pay}','${studio}','${appt}',5000,'paid_cash','confirmed','${key}','${actor}','original');
create table public.payment_refunds(id uuid, studio_id uuid, appointment_id uuid, amount_cents int, kind text, status text, submission_id uuid, requested_by_practitioner_id uuid, reason text, attempt_id uuid, external_payment_id uuid, reduced_bill_id uuid);
insert into public.payment_refunds values ('${ref}','${studio}','${appt}',500,'payment_reversal','succeeded','${key}','${actor}','initial',null,'${pay}',null);
create function public.session_actor_practitioner(uuid) returns uuid language sql as $$select '${actor}'::uuid$$;
create function public.is_studio_owner(uuid) returns boolean language sql as $$select true$$;
create function public.platform_rollout_enabled_for(text,uuid) returns boolean language sql as $$select true$$;
create function public.appointment_settlement_lock_key(uuid) returns bigint language sql as $$select 1::bigint$$;
${body("0394_visit_payment_commands", "create function public.record_visit_external_payment(")}
${body("0461_tax_reversal", "create or replace function public.request_payment_refund(")}
`);
const cash = (note) =>
  q("select * from public.record_visit_external_payment($1,$2,'paid_cash',5000,$3,$4)", [
    studio,
    appt,
    key,
    note,
  ]);
const refund = (kind, reason) =>
  q("select * from public.request_payment_refund($1,$2,null,$3,500,$4,$5,$6)", [
    studio,
    appt,
    pay,
    kind,
    reason,
    key,
  ]);
async function check(patched) {
  assert.equal((await cash(" original ")).payment_id, pay);
  assert.equal((await refund("payment_reversal", " initial ")).refund_id, ref);
  const results = [
    (await cash("other")).result,
    (await refund("price_reduction", "initial")).result,
    (await refund("payment_reversal", "other")).result,
  ];
  console.log("6331 / 6332 / 6333", results);
  assert.deepEqual(
    results,
    patched
      ? Array(3).fill("submission_reused")
      : ["already_recorded", "already_requested", "already_requested"],
  );
}
await check(false);
await pg.exec(up(mig));
await check(true);
await pg.exec(down(mig));
await check(false);
await pg.close();
