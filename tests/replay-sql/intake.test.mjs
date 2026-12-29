import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync as read } from "node:fs";
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
test("6502–6506 initial intake delivery survives a worker exit and a database restart", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "intake-restart-"));
  let pg = new PGlite(dir);
  t.after(async () => {
    try {
      if (!pg.closed) await pg.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  const up = (n) => read("supabase/migrations/" + n + ".sql", "utf8"),
    down = (n) => read("supabase/rollbacks/" + n + ".down.sql", "utf8");
  const mig = "0724_intake_request_receipts",
    mail = "0717_intake_resend_receipts";
  const q = async (s, params = []) => (await pg.query(s, params)).rows[0];
  const [studio, actor, client, key] = Array.from({ length: 4 }, () => uuid());
  await pg.exec(`
create role anon;create role authenticated;create role service_role;
create schema action_replay_internal;
create table public.studios(id uuid primary key);
create table public.practitioners(id uuid, studio_id uuid, active boolean);
create table public.clients(id uuid, studio_id uuid, archived_at timestamptz);
create table public.client_intake_forms(
 id uuid primary key default gen_random_uuid(), created_at timestamptz default now(), studio_id uuid,
 client_id uuid, requested_at timestamptz, requested_by uuid, questionnaire_snapshot jsonb, status text default 'in_progress',
 deleted_at timestamptz, intake_link_send_count integer, intake_link_expires_at timestamptz, intake_link_last_sent_at timestamptz
);
insert into public.studios values ('${studio}');
insert into public.practitioners values ('${actor}','${studio}',true);
insert into public.clients values ('${client}','${studio}',null);
${up(mail)}
${up(mig)}
`);
  const digest = "a".repeat(64);
  const request = async (id = key, assisted = false, email = digest) =>
    (
      await q("select public.issue_staff_intake_once($1,$2,$3,$4,$5,$6) receipt", [
        studio,
        actor,
        client,
        id,
        assisted,
        email,
      ])
    ).receipt;
  await pg.close();
  const worker = fork(
    new URL("./reserve-intake.mjs", import.meta.url),
    [dir, studio, actor, client, key, digest],
    { env: {}, execArgv: [], timeout: 30000 },
  );
  const exited = once(worker, "exit");
  let committed;
  worker.once("message", (receipt) => {
    committed = receipt;
    worker.kill("SIGKILL");
  });
  assert.deepEqual(await exited, [null, "SIGKILL"]);
  assert.ok(committed);
  pg = new PGlite(dir);
  const a = await request();
  assert.deepEqual(a, committed.form);
  assert.deepEqual(await request(), a);
  await assert.rejects(request(key, false, null), (e) => e.code === "HN409");
  const args = [studio, actor, key, client, a.id, digest];
  const reserve = async () =>
    (await q("select public.reserve_intake_resend($1,$2,$3,$4,$5,clock_timestamp(),$6) receipt", args))
      .receipt;
  assert.deepEqual(await reserve(), committed.reservation);
  let sends = 0;
  if (!(await reserve()).settled) sends++;
  for (let i = 0; i < 2; i++)
    assert.equal(
      (await q("select public.settle_intake_resend($1,$2,$3,$4,$5,$6) settled", args)).settled,
      true,
    );
  assert.equal((await q("select intake_link_send_count n from public.client_intake_forms")).n, 1);
  await pg.close();
  pg = new PGlite(dir);
  if (!(await reserve()).settled) sends++;
  assert.equal(sends, 1);
  assert.deepEqual(await reserve(), { ...committed.reservation, settled: true });
  assert.notEqual((await request(uuid())).id, a.id);
  console.log("6502 initial issue, conflict, send settlement, intentional repeat passed");
  await pg.exec("update public.client_intake_forms set status='submitted'");
  await assert.rejects(request(), (e) => e.code === "HN409");
  const b = await request(uuid(), true, null);
  const resume = uuid();
  assert.deepEqual(await request(resume, true, null), b);
  assert.equal(
    (await q("select count(*)::int n from public.client_intake_forms where status='in_progress'")).n,
    1,
  );
  console.log("6503 terminal protection and assisted sharing passed");
  await pg.exec("update public.client_intake_forms set status='submitted'");
  await assert.rejects(request(resume, true, null), (e) => e.code === "HN409");
  console.log("6505 no stale replacement");
  await pg.exec(down(mig) + down(mail));
  assert.equal((await q("select count(*)::int n from public.client_intake_forms")).n, 3);
  console.log("rollback preserved 3 forms");
  await pg.close();
});
