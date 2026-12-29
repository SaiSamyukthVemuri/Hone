import { PGlite } from "@electric-sql/pglite";
import { readFileSync as read } from "node:fs";
import assert from "node:assert/strict";
const pg = new PGlite();
const sql = (n) => read("supabase/migrations/" + n + ".sql", "utf8");
const alert = sql("0213_platform_lead_alerts");
await pg.exec(
  "create role anon;create role authenticated;create role service_role;create table public.demo_requests(id uuid primary key);create table public.waitlist(id uuid primary key);",
);
await pg.exec(
  sql("0113_admin_action_events").match(
    /create table if not exists public.admin_action_events[\s\S]+?\n\);/,
  )[0],
);
await pg.exec(alert.match(/create table public.platform_lead_alerts[\s\S]+?\n\);/)[0]);
await pg.exec(
  alert.match(/create or replace function public.requeue_platform_lead_alert\([\s\S]+?\n\$\$;/)[0],
);
await pg.exec(sql("0711_lead_alert_review"));
const one = async (s, params = []) => (await pg.query(s, params)).rows[0];
const actor = (await one("select gen_random_uuid() id")).id;
for (const [seed, decision] of [
  [3107, "received"],
  [3108, "verified_unsent"],
]) {
  const { id } = await one("insert into demo_requests values(gen_random_uuid()) returning id");
  await pg.query(
    "insert into platform_lead_alerts(id,lead_kind,demo_request_id,event_at,status,attempt_count,first_attempted_at,failed_at,last_error_code,last_error_at) values ($1,'demo_request',$1,now(),'failed',2,now(),now(),'provider_timeout',now())",
    [id],
  );
  const review = async (d) =>
    (await one("select review_platform_lead_alert($1,1,$2,$3) result", [id, d, actor])).result;
  assert.equal(await review("retry"), "possible_duplicate");
  assert.equal(await review(decision), decision === "received" ? "received" : "requeued");
  assert.equal(await review(decision), decision === "received" ? "not_failed" : "stale_generation");
  const row = await one(
    "select status,send_generation g,operator_received_at is not null received from platform_lead_alerts where id=$1",
    [id],
  );
  assert.deepEqual(
    row,
    decision === "received"
      ? { status: "accepted", g: 1, received: true }
      : { status: "pending", g: 2, received: false },
  );
  assert.equal((await one("select count(*)::int n from admin_action_events where target_id=$1", [id])).n, 1);
  console.log(seed, decision, row);
}
for (const role of ["anon", "authenticated", "service_role"])
  assert.equal(
    (
      await one(
        "select has_function_privilege($1,'review_platform_lead_alert(uuid,integer,text,uuid)','execute') allowed",
        [role],
      )
    ).allowed,
    role === "service_role",
  );
console.log(await one("select version()"));
await pg.exec(read("supabase/rollbacks/0711_lead_alert_review.down.sql", "utf8"));
assert.equal((await one("select count(*)::int n from admin_action_events")).n, 2);
assert.equal((await one("select count(*)::int n from platform_lead_alerts where status='accepted'")).n, 1);
console.log("rollback passed");
await pg.close();
