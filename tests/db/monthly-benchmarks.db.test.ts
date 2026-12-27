import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { adminTx, closePool, type UserQuery } from "./helpers/harness";

afterAll(closePool);

async function ownerSession(run: UserQuery, user: string) {
  await run("set local role authenticated");
  await run("select set_config('request.jwt.claims',$1,true)", [JSON.stringify({ sub: user, role: "authenticated" })]);
}

async function denied(run: UserQuery, sql: string, params: unknown[] = [], code = "42501") {
  await run("savepoint refusal");
  await expect(run(sql, params)).rejects.toMatchObject({ code });
  await run("rollback to refusal");
  await run("release savepoint refusal");
}

async function studio(run: UserQuery, role: string, active = true) {
  const id = randomUUID();
  const user = randomUUID();
  const email = user + "@harness.local";
  await run("insert into auth.users(id,email) values ($1,$2)", [user, email]);
  await run("insert into public.studios(id,name,owner_email,timezone) values ($1,'Benchmark test',$2,'America/Toronto')", [id, email]);
  await run(`insert into public.practitioners (id,studio_id,user_id,display_name,email,role,active)
    values ($1,$1,$2,'Synthetic',$3,$4,$5)`, [id, user, email, role, active]);
  return { id, user };
}

const read = "select public.read_studio_benchmarks($1) as report";
const join = "select public.set_benchmark_participation($1,true,$2,1) as revision";
const leave = "select public.set_benchmark_participation($1,false,$2,1) as revision";
const publish = "select public.publish_monthly_benchmarks() as outcome";

describe("benchmark roles and withdrawal", () => {
  it("requires an active owner, explicit enrollment and a current revision", async () => {
    await adminTx(async run => {
      await run("savepoint fixture");
      const owner = await studio(run, "owner");
      const other = await studio(run, "owner");
      const member = await studio(run, "practitioner");
      const inactive = await studio(run, "owner", false);
      await run("update hone_benchmarks.rollout set enabled=false");
      await run("set local role anon");
      await denied(run, read, [owner.id]);
      await denied(run, join, [owner.id, 0]);
      await denied(run, publish);
      await run("reset role");
      await ownerSession(run, owner.user);
      await denied(run, join, [owner.id, 0]);
      await run("reset role");
      await run("update hone_benchmarks.rollout set enabled=true");
      for (const subject of [member, inactive]) {
        await ownerSession(run, subject.user);
        await denied(run, read, [subject.id]);
        await denied(run, join, [subject.id, 0]);
        await run("reset role");
      }
      await ownerSession(run, owner.user);
      await denied(run, read, [other.id]);
      await denied(run, join, [other.id, 0]);
      await denied(run, publish);
      await denied(run, "select * from hone_benchmarks.decisions");
      await denied(run, "select * from hone_benchmarks.releases");
      expect((await run(read, [owner.id])).rows[0].report).toMatchObject({ joined: false, revision: 0, network: null });
      expect((await run(join, [owner.id, 0])).rows[0].revision).toBe(1);
      await denied(run, leave, [owner.id, 0], "40001");
      expect((await run(join, [owner.id, 1])).rows[0].revision).toBe(1);
      await run("reset role");
      await run("update hone_benchmarks.rollout set enabled=false");
      await ownerSession(run, owner.user);
      expect((await run(leave, [owner.id, 1])).rows[0].revision).toBe(2);
      expect((await run(read, [owner.id])).rows[0].report).toMatchObject({ joined: false, revision: 2 });
      await run("reset role");
      await run("set local role service_role");
      await denied(run, join, [owner.id, 2]);
      await denied(run, read, [owner.id]);
      await run("reset role");
      expect((await run("select actor_id, opted_in from hone_benchmarks.decisions where studio_id=$1 order by revision", [owner.id])).rows)
        .toEqual([{ actor_id: owner.user, opted_in: true }, { actor_id: owner.user, opted_in: false }]);
      await run("rollback to fixture");
    });
  });

  it("seals one network result and never reissues it after a contributor exits", async () => {
    await adminTx(async run => {
      await run("savepoint fixture");
      await run("update hone_benchmarks.rollout set enabled=true");
      const clinics = [];
      for (let i = 0; i < 21; i++) clinics.push(await studio(run, "owner"));
      const ids = clinics.map(c => c.id);
      await run(`insert into hone_benchmarks.decisions(studio_id, revision, actor_id, opted_in, decided_at, notice_version)
        select studio_id,1,user_id,true,now() - interval '3 months',1 from public.practitioners
        where studio_id=any($1::uuid[])`, [ids]);
      await run("update hone_benchmarks.decisions set decided_at=now() where studio_id=$1", [ids[20]]);
      await run(`insert into public.clients (id,studio_id,name)
        select md5(s::text || ':' || n::text)::uuid,s,'Synthetic' from unnest($1::uuid[]) s cross join generate_series(1,20) n`, [ids]);
      await run(`insert into public.appointments(studio_id, practitioner_id, client_id, starts_at, ends_at, duration_minutes, status)
        select s,s,md5(s::text || ':' || (1+n%(case when s=$2 then 19 else 20 end))::text)::uuid,t,t+interval '30 minutes',30,
          case when n<39 then 'completed' when n<45 then 'cancelled' else 'no_show' end
        from unnest($1::uuid[]) s cross join generate_series(0,49) n
        cross join lateral (select (date_trunc('month',now() at time zone 'UTC') - interval '1 month'
          + n * interval '1 hour') at time zone 'America/Toronto' as t) times where s <> $3 or n < 49`, [ids, ids[18], ids[19]]);
      const waiting = (await run("select extract(day from now() at time zone 'UTC') < 3 as waiting")).rows[0].waiting;
      if (!waiting) {
        await run("savepoint insufficient");
        expect((await run(publish)).rows[0].outcome).toBe("suppressed");
        expect((await run(publish)).rows[0].outcome).toBe("sealed");
        await run("rollback to insufficient");
      }
      for (const index of [18, 19]) {
        await run(`insert into public.appointments(studio_id, practitioner_id, client_id, starts_at, ends_at, duration_minutes, status)
          select $1::uuid, $1::uuid, md5($1::text || ':20')::uuid, t, t + interval '30 minutes', 30, 'completed'
          from (select (date_trunc('month',now() at time zone 'UTC') - interval '1 month' + interval '4 days')
                at time zone 'America/Toronto' as t) extra`, [ids[index]]);
        if (index === 18 && !waiting) {
          await run("savepoint nineteen");
          expect((await run(publish)).rows[0].outcome).toBe("suppressed");
          await run("rollback to nineteen");
        }
      }
      await run("set local role service_role");
      const outcome = (await run(publish)).rows[0].outcome;
      await run("reset role");
      if (waiting) {
        expect(outcome).toBe("waiting");
        await run("rollback to fixture");
        return;
      }
      expect(outcome).toBe("published");
      await ownerSession(run, clinics[20].user);
      expect((await run(read, [ids[20]])).rows[0].report.network).toBeNull();
      await run("reset role");
      await ownerSession(run, clinics[0].user);
      const report = (await run(read, [ids[0]])).rows[0].report;
      expect(report.network).toEqual({ version: 1, month: report.month, completed: 80, cancelled: 10, no_show: 10 });
      expect(report.completed).toBe(39);
      await run(leave, [ids[0], 1]);
      await run("reset role");
      await run("set local role service_role");
      expect((await run(publish)).rows[0].outcome).toBe("sealed");
      await run("reset role");
      await ownerSession(run, clinics[1].user);
      expect((await run(read, [ids[1]])).rows[0].report.network).toBeNull();
      await run("rollback to fixture");
    });
  }, 60000);
});
