import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { adminQuery, adminTx, asRole, asUser, closePool, seedStudio, type SeededStudio, type UserQuery } from "./helpers/harness";
const KEY = "charting_new_view_xcell";
const SQL_PATH = "supabase/migrations/0362_platform_rollout_control.sql";
const ACTOR = randomUUID();
const auditActors = [ACTOR, randomUUID(), randomUUID(), randomUUID()];
const EMAIL = "operator@example.invalid";
let A: SeededStudio;
let B: SeededStudio;
const created: string[] = [];
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const svc = <T>(fn: (q: (t: string, p?: unknown[]) => Promise<{ rows: Record<string, any>[] }>) => Promise<T>) =>
  adminTx(async (q) => {
    await q(`set local role service_role`);
    return fn(q);
  });
const setMode = (mode: string, actor = ACTOR, email = EMAIL, key = KEY) => svc(async (q) => (await q(`select public.set_platform_rollout_mode($1,$2,$3,$4) as r`, [key, mode, actor, email])).rows[0].r as string);
const add = (studio: string | null) => svc(async (q) => (await q(`select public.add_platform_rollout_studio($1,$2,$3,$4) as r`, [KEY, studio, ACTOR, EMAIL])).rows[0].r as string);
const remove = (studio: string) => svc(async (q) => (await q(`select public.remove_platform_rollout_studio($1,$2,$3,$4) as r`, [KEY, studio, ACTOR, EMAIL])).rows[0].r as string);
const enabled = (studio: string | null, key = KEY) => svc(async (q) => (await q(`select public.platform_rollout_enabled_for($1,$2) as r`, [key, studio])).rows[0].r as boolean);
const audit = () => adminQuery(`select actor_user_id, actor_email, actor_role, studio_id, target_type, target_id, action, outcome, metadata from public.admin_action_events where target_type='platform_rollout' and actor_user_id = any($1::uuid[]) order by created_at, id`, [auditActors]).then((r) => r.rows);
const clearAudit = () => adminQuery(
  `delete from public.admin_action_events where target_type='platform_rollout' and actor_user_id = any($1::uuid[])`,
  [auditActors],
);
// Keep timestamps as SQL text so restoring a rollout preserves microseconds.
const snapshot = async () => (await adminQuery(`
  select (select jsonb_agg(r order by key) from public.platform_rollouts r) as modes,
         (select jsonb_agg(s order by rollout_key,studio_id) from public.platform_rollout_studios s) as pilots,
         (select jsonb_agg(a order by id) from public.admin_action_events a where target_type='platform_rollout') as events,
         mode, updated_by, updated_at::text as changed_at
  from public.platform_rollouts where key=$1`, [KEY])).rows[0];
let original: Awaited<ReturnType<typeof snapshot>> | undefined;

// 0362's rollback needs a completely empty pilot list and no other live modes.
// No concurrent connection can see these temporary changes, including on failure.
const isolatedRollouts = (run: (q: UserQuery) => Promise<void>) => adminTx(async q => {
  await q("savepoint original_schema");
  await q("delete from public.platform_rollout_studios");
  await q("update public.platform_rollouts set mode='off'");
  await run(q);
  await q("rollback to savepoint original_schema");
});
beforeAll(async () => {
  const have = await adminQuery(`select to_regclass('public.platform_rollouts') as t`);
  if (!have.rows[0].t) await adminQuery(readFileSync(SQL_PATH, "utf8"));
  original = await snapshot();
  expect(original).toBeDefined();
  A = await seedStudio("rollout-a", { frontDesk: false });
  created.push(A.studioId);
  B = await seedStudio("rollout-b", { frontDesk: false });
  created.push(B.studioId);
  await adminQuery(`update public.platform_rollouts set mode='off', updated_by=null where key=$1`, [KEY]);
});
afterAll(async () => {
  try {
    const prior = original;
    if (!prior) return;
    await clearAudit();
    await adminTx(async q => {
      await q(`update public.platform_rollouts set mode=$2, updated_by=$3, updated_at=$4 where key=$1`,
        [KEY, prior.mode, prior.updated_by, prior.changed_at]);
      await q("delete from public.studios where id = any($1::uuid[])", [created]);
    });
    expect(await snapshot()).toEqual(original);
  } finally {
    await closePool();
  }
});
describe("the resolver (fails closed)", () => {
  it("is disabled in OFF mode, for an unknown key, and for a missing studio id", async () => {
    expect(await enabled(A.studioId)).toBe(false);
    expect(await enabled(B.studioId)).toBe(false);
    expect(await enabled(A.studioId, "no_such_key")).toBe(false);
    expect(await enabled(null)).toBe(false);
  });
  it("PILOT: true only for member studios; ALL: true for every studio, with or without membership; OFF again: false for all", async () => {
    expect(await setMode("pilot")).toBe("changed");
    expect(await enabled(A.studioId)).toBe(false);
    expect(await add(A.studioId)).toBe("added");
    expect(await enabled(A.studioId)).toBe(true);
    expect(await enabled(B.studioId)).toBe(false);
    expect(await setMode("all")).toBe("changed");
    expect(await enabled(B.studioId)).toBe(true);
    expect(await enabled(null)).toBe(false);
    expect(await setMode("off")).toBe("changed");
    expect(await enabled(A.studioId)).toBe(false);
    expect(await enabled(B.studioId)).toBe(false);
  });
  it("ALL then back to PILOT (and OFF then PILOT) KEEPS the member list", async () => {
    await setMode("all");
    await setMode("pilot");
    expect(await enabled(A.studioId)).toBe(true);
    expect(await enabled(B.studioId)).toBe(false);
    await setMode("off");
    await setMode("pilot");
    expect(await enabled(A.studioId)).toBe(true);
    expect(await remove(A.studioId)).toBe("removed");
    expect(await enabled(A.studioId)).toBe(false);
    await setMode("off");
  });
  it("deleting a pilot studio removes its membership (cascade)", async () => {
    const S = await seedStudio("rollout-del", { frontDesk: false });
    created.push(S.studioId);
    await setMode("pilot");
    await add(S.studioId);
    expect((await adminQuery(`select count(*)::int n from public.platform_rollout_studios where studio_id=$1`, [S.studioId])).rows[0].n).toBe(1);
    await adminQuery(`delete from public.studios where id=$1`, [S.studioId]);
    expect((await adminQuery(`select count(*)::int n from public.platform_rollout_studios where studio_id=$1`, [S.studioId])).rows[0].n).toBe(0);
    await setMode("off");
  });
});
describe("only the service role can use any of it", () => {
  it("authenticated and anon cannot call a command or read either table; service_role cannot read the tables directly either", async () => {
    for (const fn of [`set_platform_rollout_mode('${KEY}','all','${ACTOR}','${EMAIL}')`, `add_platform_rollout_studio('${KEY}','${A.studioId}','${ACTOR}','${EMAIL}')`, `remove_platform_rollout_studio('${KEY}','${A.studioId}','${ACTOR}','${EMAIL}')`, `platform_rollout_enabled_for('${KEY}','${A.studioId}')`, `list_platform_rollout('${KEY}')`, `log_refused_platform_rollout_attempt('${ACTOR}','platform_rollout_mode_set')`]) {
      await expect(asUser(A.userId, (q) => q(`select public.${fn}`)), fn).rejects.toThrow(/permission denied/);
      await expect(asRole("anon", (q) => q(`select public.${fn}`)), fn).rejects.toThrow(/permission denied/);
    }
    for (const t of ["platform_rollouts", "platform_rollout_studios"]) {
      await expect(asUser(A.userId, (q) => q(`select * from public.${t}`))).rejects.toThrow(/permission denied/);
      await expect(asRole("anon", (q) => q(`select * from public.${t}`))).rejects.toThrow(/permission denied/);
      await expect(asRole("service_role", (q) => q(`select * from public.${t}`))).rejects.toThrow(/permission denied/);
    }
    await expect(asRole("service_role", (q) => q(`select public.platform_rollout_check_actor('${ACTOR}','${EMAIL}')`))).rejects.toThrow(/permission denied/);
  });
});
describe("commands refuse bad input and write nothing", () => {
  it.each([
    ["unknown mode", () => setMode("sometimes")],
    ["unknown key", () => setMode("all", ACTOR, EMAIL, "other_key")],
    ["no actor", () => setMode("all", null as never)],
    ["email with a space", () => setMode("all", ACTOR, "a b@example.invalid")],
    ["email with no @", () => setMode("all", ACTOR, "operator.example.invalid")],
    ["email too long", () => setMode("all", ACTOR, "a".repeat(250) + "@x.io")],
    ["email with a control char", () => setMode("all", ACTOR, "a\u0001b@example.invalid")],
  ])("%s", async (_n, call) => {
    const before = (await audit()).length;
    await expect(call()).rejects.toThrow();
    expect((await adminQuery(`select mode from public.platform_rollouts where key=$1`, [KEY])).rows[0].mode).toBe("off");
    expect((await audit()).length).toBe(before);
  });
  it("adding an unknown studio is not_found, a repeat add is exists, removing a non-member is absent: none writes an audit row", async () => {
    await setMode("pilot");
    const before = (await audit()).length;
    expect(await add(randomUUID())).toBe("not_found");
    expect(await add(null)).toBe("not_found");
    expect(await add(A.studioId)).toBe("added");
    const mid = (await audit()).length;
    expect(await add(A.studioId)).toBe("exists");
    expect(await remove(B.studioId)).toBe("absent");
    expect((await audit()).length).toBe(mid);
    expect(mid).toBe(before + 1);
    expect(await setMode("pilot")).toBe("unchanged");
    expect((await audit()).length).toBe(mid);
    await remove(A.studioId);
    await setMode("off");
  });
});
describe("the audit row", () => {
  it("one row per change with constant action/target_type, the actor id, and metadata of EXACTLY the allowed keys", async () => {
    await clearAudit();
    await setMode("pilot");
    await add(A.studioId);
    await remove(A.studioId);
    await setMode("all");
    const rows = await audit();
    expect(rows.map((r) => r.action)).toEqual(["platform_rollout_mode_set", "platform_rollout_studio_added", "platform_rollout_studio_removed", "platform_rollout_mode_set"]);
    for (const r of rows) {
      expect(r).toMatchObject({ actor_user_id: ACTOR, actor_email: EMAIL, actor_role: "admin", target_type: "platform_rollout", target_id: KEY, outcome: "succeeded" });
    }
    expect(Object.keys(rows[0].metadata).sort()).toEqual(["mode_after", "mode_before"]);
    expect(rows[0].metadata).toEqual({ mode_before: "off", mode_after: "pilot" });
    expect(Object.keys(rows[1].metadata)).toEqual(["studio_id"]);
    expect(rows[1].metadata.studio_id).toBe(A.studioId);
    expect(rows[1].studio_id).toBe(A.studioId);
    expect(rows[3].metadata).toEqual({ mode_before: "pilot", mode_after: "all" });
    expect((await adminQuery(`select updated_by from public.platform_rollouts where key=$1`, [KEY])).rows[0].updated_by).toBe(ACTOR);
    await setMode("off");
  });
  it("a blocked non-admin attempt: user id only, ONE row per user per action per 10 minutes, none for an unknown action or no user", async () => {
    await clearAudit();
    const user = auditActors[1];
    const log = (u: string | null, a: string) => svc(async (q) => (await q(`select public.log_refused_platform_rollout_attempt($1,$2) as r`, [u, a])).rows[0].r as boolean);
    expect(await log(user, "platform_rollout_mode_set")).toBe(true);
    for (let i = 0; i < 5; i++) expect(await log(user, "platform_rollout_mode_set")).toBe(false);
    expect(await log(user, "platform_rollout_studio_added")).toBe(true);
    expect(await log(auditActors[2], "platform_rollout_mode_set")).toBe(true);
    expect(await log(null, "platform_rollout_mode_set")).toBe(false);
    expect(await log(user, "something_else")).toBe(false);
    const rows = await audit();
    expect(rows).toHaveLength(3);
    for (const r of rows) expect(r).toMatchObject({ outcome: "blocked", actor_email: null, metadata: {} });
    await adminQuery(`update public.admin_action_events set created_at = now() - interval '11 minutes' where target_type='platform_rollout' and actor_user_id=$1`, [user]);
    expect(await log(user, "platform_rollout_mode_set")).toBe(true);
  });
  it("concurrent blocked attempts by one user still write only one row", async () => {
    await clearAudit();
    const user = auditActors[3];
    const log = () => svc(async (q) => (await q(`select public.log_refused_platform_rollout_attempt($1,'platform_rollout_mode_set') as r`, [user])).rows[0].r as boolean);
    const results = await Promise.all([log(), log(), log(), log()]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect((await audit()).length).toBe(1);
  });
});
describe("INVARIANT: switching the rollout never creates, edits or retires a machine, reading, capture or block", () => {
  it("row counts and content hashes of the studio-facing tables are identical across off, pilot, all, member changes and back", async () => {
    const m = randomUUID();
    await adminQuery(`insert into public.studio_machines (id, studio_id, machine_profile_id, machine_profile_version, display_name) values ($1,$2,'dectro-apilus:senior-3g',3,'Synthetic unit')`, [m, A.studioId]);
    const tables = ["studio_machines", "treatment_setup_readings", "treatment_setup_captures", "treatment_setup_submissions", "session_blocks", "block_write_receipts", "sessions", "clients", "practitioners", "studios"];
    const snap = async () => {
      const out: Record<string, string> = {};
      for (const t of tables) out[t] = (await adminQuery(`select count(*)::text || ':' || coalesce(md5(string_agg(to_jsonb(x)::text, '|' order by to_jsonb(x)::text)), '') as h from public.${t} x`)).rows[0].h;
      return out;
    };
    const before = await snap();
    for (const step of [() => setMode("pilot"), () => add(A.studioId), () => add(B.studioId), () => setMode("all"), () => remove(B.studioId), () => setMode("off"), () => setMode("pilot"), () => remove(A.studioId), () => setMode("off")]) await step();
    expect(await snap()).toEqual(before);
    await adminQuery(`delete from public.studio_machines where id=$1`, [m]);
  });
});
describe("admin read", () => {
  it("returns the mode, who set it (user id), and the pilot studios by NAME in one call, and an empty-membership row when there are none", async () => {
    await isolatedRollouts(async q => {
      await q("set local role service_role");
      await q("select public.set_platform_rollout_mode($1,'pilot',$2,$3)", [KEY, ACTOR, EMAIL]);
      await q("select public.add_platform_rollout_studio($1,$2,$3,$4)", [KEY, A.studioId, ACTOR, EMAIL]);
      const rows = (await q("select * from public.list_platform_rollout($1)", [KEY])).rows;
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ mode: "pilot", updated_by: ACTOR, studio_id: A.studioId, added_by: ACTOR });
      expect(typeof rows[0].studio_name).toBe("string");
      await q("select public.remove_platform_rollout_studio($1,$2,$3,$4)", [KEY, A.studioId, ACTOR, EMAIL]);
      const none = (await q("select * from public.list_platform_rollout($1)", [KEY])).rows;
      expect(none).toHaveLength(1);
      expect(none[0].studio_id).toBeNull();
    });
  });
});
describe("rollback", () => {
  it("is REFUSED while a mode is live or a pilot row exists, and drops cleanly once Off with no pilots", async () => {
    // Exercise the original rollback inside a savepoint. Recreating 0362 alone
    // would lose subsequent protections (including 0499) and the current constraints.
    const RB = readFileSync("supabase/rollbacks/0362_platform_rollout_control.down.sql", "utf8")
      .replace(/^begin;$/m, "").replace(/commit;\s*$/, "");
    await isolatedRollouts(async q => {
      const refused = async () => {
        await q("savepoint refusal");
        await expect(q(RB)).rejects.toThrow(/REFUSED/);
        await q("rollback to savepoint refusal");
        await q("release savepoint refusal");
      };
      await q("update public.platform_rollouts set mode='pilot' where key=$1", [KEY]);
      await refused();
      await q("insert into public.platform_rollout_studios(rollout_key,studio_id) values ($1,$2)", [KEY, A.studioId]);
      await q("update public.platform_rollouts set mode='off' where key=$1", [KEY]);
      await refused();
      await q("delete from public.platform_rollout_studios where rollout_key=$1 and studio_id=$2", [KEY, A.studioId]);
      await q(RB);
      expect((await q("select to_regclass('public.platform_rollouts') as t")).rows[0].t).toBeNull();
    });
  });
});
