import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, expect, it } from "vitest";
import { adminQuery, asRole, asUser, closePool, seedStudio } from "./helpers/harness";

afterAll(closePool);

it("[seed 6233] 0716 claims two people across concurrent workers and never consumes future people on replay", async () => {
  const { studioId, userId } = await seedStudio("bulk-replay");
  const key = randomUUID();
  const join = async () => {
    const row = await adminQuery("select result from public.join_new_client_waitlist($1,$2,$3,null)", [
      studioId, "Test", randomUUID() + "@example.test",
    ]);
    expect(row.rows[0].result).toBe("created");
  };
  for (let i = 0; i < 4; i++) await join();
  const claim = (request = key, count = 2) => adminQuery(
    "select * from public.claim_new_client_waitlist_entries_once($1,$2,$3,$4)",
    [studioId, userId, count, request],
  );
  const remaining = async () => (await adminQuery(
    "select count(*)::int as n from public.new_client_waitlist_entries where studio_id=$1 and status='waiting'", [studioId],
  )).rows[0].n;
  const results = await Promise.all([claim(), claim()]);
  expect(results.map(r => r.rows.length).sort()).toEqual([0, 2]);
  expect(await remaining()).toBe(2);
  await expect(claim(key, 1)).rejects.toMatchObject({ code: "HN409" });
  await claim(randomUUID());
  expect(await remaining()).toBe(0);
  const empty = randomUUID();
  expect((await claim(empty)).rows).toEqual([]);
  await join();
  await claim(empty);
  expect(await remaining()).toBe(1);
});

it.each([6234, 6235])("[seed %i] 0716 creates one recurring rule even when no occurrences are materialized", async seed => {
  const { studioId, practitionerId } = await seedStudio(`rule-${seed}`);
  const key = randomUUID();
  const active = seed === 6235;
  const create = async (label = "Lunch", horizon = 14) => (await adminQuery(
    `select public.create_recurring_break_rule_once(
      $1,$2,array[1,3],time '12:00',time '12:30',$3,$4,current_date+$5::integer,null,$6
    ) as outcome`, [studioId, label, active, practitionerId, horizon, key],
  )).rows[0].outcome;
  expect((await Promise.all([create(), create()])).sort()).toEqual(["created", "replayed"]);
  expect(await create("Lunch", 15)).toBe("replayed");
  await expect(create("Changed")).rejects.toMatchObject({ code: "HN409" });
  const result = await adminQuery(
    `select r.id, count(o.rule_id)::int as occurrences
     from public.studio_recurring_break_rules r
     left join public.studio_recurring_break_occurrences o on o.rule_id=r.id
     where r.studio_id=$1 group by r.id`, [studioId],
  );
  expect(result.rows).toHaveLength(1);
  expect(result.rows[0].occurrences > 0).toBe(active);
});

it("[seed 6236] 0716 rotates once, rolls a failed write back and respects revocation", async () => {
  const { studioId, userId, practitionerId } = await seedStudio("rotate-once");
  const key = randomUUID();
  const rotate = (hash: string, request = key) => asUser(userId, async query => (
    await query("select public.rotate_own_calendar_feed_token_once($1,$2,$3) as winner", [studioId, hash, request])
  ).rows[0].winner);
  const current = async () => (await adminQuery(
    "select calendar_feed_token_hash from public.practitioners where id=$1", [practitionerId],
  )).rows[0].calendar_feed_token_hash;
  const outsider = randomUUID();
  await adminQuery("insert into auth.users (id,email) values ($1,$2)", [outsider, outsider + "@example.test"]);
  const denied = await asUser(outsider, query => query(
    "select public.rotate_own_calendar_feed_token_once($1,$2,$3) as winner", [studioId, "f".repeat(64), key],
  ));
  expect(denied.rows).toEqual([{ winner: null }]);
  expect(await current()).toBeNull();
  expect((await adminQuery(
    "select 1 from action_replay_internal.receipts where studio_id=$1 and request_id=$2", [studioId, key],
  )).rows).toEqual([]);
  await expect(rotate("malformed")).rejects.toMatchObject({ code: "23514" });
  const hashes = [randomBytes(32).toString("hex"), randomBytes(32).toString("hex")];
  const winners = await Promise.all(hashes.map(hash => rotate(hash)));
  expect(winners.filter(Boolean)).toEqual([practitionerId]);
  expect(await current()).toBe(hashes[winners.indexOf(practitionerId)]);
  await asUser(userId, query => query("select public.set_own_calendar_feed_token_hash($1,null)", [studioId]));
  expect(await rotate(hashes[0])).toBeNull();
  expect(await current()).toBeNull();
  const other = await seedStudio("rotate-other");
  const refused = await asUser(other.userId, query => query(
    "select public.rotate_own_calendar_feed_token_once($1,$2,$3) as winner", [studioId, hashes[0], randomUUID()],
  ));
  expect(refused.rows[0].winner).toBeNull();
  expect(await current()).toBeNull();
  expect(await rotate(hashes[1], randomUUID())).toBe(practitionerId);
});

it("0716 keeps reservation data inaccessible to runtime roles", async () => {
  for (const role of ["anon", "authenticated", "service_role"] as const) {
    await expect(asRole(role, query => query("select * from action_replay_internal.receipts limit 1")))
      .rejects.toMatchObject({ code: "42501" });
  }
});

it("seed 6237 saves one confirmed studio tax per request and rejects a different rate", async () => {
  const { studioId, userId } = await seedStudio("tax-replay");
  const key = randomUUID();
  const save = (rate: number, id = key) => asUser(userId, query => query(
    "select result from public.create_studio_tax_once($1,'Test',$2,current_date,true,$3)", [studioId,rate,id],
  ));
  const count = async () => (await adminQuery("select count(*)::int n from public.studio_taxes where studio_id=$1", [studioId])).rows[0].n;
  const before = await count();
  await Promise.all([save(1000), save(1000)]);
  await expect(save(2000)).rejects.toMatchObject({ code: "HN409" });
  expect(await count()).toBe(before+1);
  await save(1000, randomUUID());
  expect(await count()).toBe(before+2);
});

it("seed 6501 settles a replayed intake email once, including a rejected digest and a lost acknowledgment", async () => {
  const { studioId, practitionerId, clientId } = await seedStudio("intake-replay");
  const intake = (await adminQuery(
    "insert into public.client_intake_forms(studio_id, client_id, status, responses) values ($1,$2,'in_progress','{}') returning id",
    [studioId, clientId],
  )).rows[0].id;
  const args = [studioId, practitionerId, randomUUID(), clientId, intake];
  const reserve = () => adminQuery(
    "select public.reserve_intake_resend($1,$2,$3,$4,$5,clock_timestamp(),repeat('a',64)) receipt", args,
  ).then(r => r.rows[0].receipt);
  const settle = (digest = "a") => adminQuery(
    "select public.settle_intake_resend($1,$2,$3,$4,$5,repeat($6,64)) settled", [...args,digest],
  ).then(r => r.rows[0].settled);
  const [a,b] = await Promise.all([reserve(), reserve()]);
  expect(a).toEqual(b);
  expect(a).toMatchObject({ settled: false, expired: false });
  expect(await settle("b")).toBe(false);
  expect(await Promise.all([settle(), settle()])).toEqual([true, true]);
  expect(await reserve()).toEqual({ ...a, settled: true });
  const result = await adminQuery(
    "select intake_link_send_count, intake_link_last_sent_at = $2::timestamptz as stamped from public.client_intake_forms where id = $1",
    [intake, a.issued_at],
  );
  expect(result.rows).toEqual([{ intake_link_send_count: 1, stamped: true }]);
});

it("[seed 6502] a lost initial request reuses the same form and the same recipient", async () => {
  const { studioId, practitionerId, clientId } = await seedStudio("intake-issue");
  const key = randomUUID();
  const issue = async (id = key, recipient = "a") => (await adminQuery(
    "select public.issue_staff_intake_once($1,$2,$3,$4,false,repeat($5,64)) receipt",
    [studioId, practitionerId, clientId, id, recipient],
  )).rows[0].receipt;
  const [a,b] = await Promise.all([issue(), issue()]);
  expect(a).toEqual(b);
  expect(await issue()).toEqual(a);
  await expect(issue(key, "b")).rejects.toMatchObject({ code: "HN409" });
  expect((await issue(randomUUID())).id).not.toEqual(a.id);
  const rows = await adminQuery("select intake_link_send_count from public.client_intake_forms where studio_id=$1", [studioId]);
  expect(rows.rows).toEqual(Array(2).fill({ intake_link_send_count: 0 }));
});

it("[seed 6503] different assisted forms racing the empty read share one open intake", async () => {
  const { studioId, practitionerId, clientId } = await seedStudio("assisted-issue");
  const issue = async () => (await adminQuery(
    "select public.issue_staff_intake_once($1,$2,$3,$4,true,null) receipt",
    [studioId, practitionerId, clientId, randomUUID()],
  )).rows[0].receipt;
  const [a,b] = await Promise.all([issue(), issue()]);
  expect(a).toEqual(b);
  expect((await adminQuery("select id, intake_link_send_count from public.client_intake_forms where studio_id=$1", [studioId])).rows)
    .toEqual([{ id: a.id, intake_link_send_count: 1 }]);
});
