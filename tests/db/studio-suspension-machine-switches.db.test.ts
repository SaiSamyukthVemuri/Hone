import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminQuery, asUser, closePool, seedStudio, type SeededStudio } from "./helpers/harness";

// HON-83 / 0554. The machine switch commands (0435) resolve the owner themselves and sit behind the machine_switches
// rollout, so the catalog sweep (rollout off on a fresh stack) cannot reach them. With the studio piloted, the owner is
// served while active and refused once the studio is suspended, with nothing written.

let A: SeededStudio;
let switchedOn = false;
let piloted = false;
const MODEL = "dectro-apilus:xcell-pro";

beforeAll(async () => {
  A = await seedStudio("suspend-machines");
  switchedOn = ((await adminQuery(`update public.platform_rollouts set mode = 'pilot', updated_at = now() where key = 'machine_switches' and mode = 'off'`)).rowCount ?? 0) > 0;
  piloted = ((await adminQuery(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ('machine_switches', $1) on conflict do nothing`, [A.studioId])).rowCount ?? 0) > 0;
});

afterAll(async () => {
  await adminQuery("select public.set_studio_suspension($1,'restore','harness cleanup',$2,'operator@harness.local',$3)", [A.studioId, randomUUID(), randomUUID()]).catch(() => undefined);
  if (piloted) await adminQuery(`delete from public.platform_rollout_studios where rollout_key = 'machine_switches' and studio_id = $1`, [A.studioId]);
  if (switchedOn) await adminQuery(`update public.platform_rollouts set mode = 'off', updated_at = now() where key = 'machine_switches' and mode = 'pilot'`);
  await closePool();
});

async function events(): Promise<number> {
  return Number((await adminQuery(`select count(*)::int as n from public.studio_machine_setting_events where studio_id = $1`, [A.studioId])).rows[0].n);
}

async function attempt<T>(fn: (q: (sql: string, p?: unknown[]) => Promise<{ rows: T[] }>) => Promise<unknown>): Promise<{ ok: boolean; msg: string }> {
  try {
    await asUser(A.userId, async (q) => fn(q as never));
    return { ok: true, msg: "" };
  } catch (e) {
    return { ok: false, msg: e instanceof Error ? e.message : String(e) };
  }
}

describe("0554: the machine switch commands refuse a suspended studio", () => {
  it("serves the owner while active, then refuses every command once suspended, writing nothing", async () => {
    const readActive = await asUser(A.userId, async (q) => (await q(`select * from public.get_studio_machine_choices() where studio_id = $1`, [A.studioId])).rows);
    expect(readActive.length, "the piloted owner reads their machine choices while active").toBeGreaterThan(0);
    const setActive = await attempt((q) => q(`select public.set_studio_machine_model($1, $2, true)`, [A.studioId, MODEL]));
    expect(setActive, "set_studio_machine_model serves the active owner").toEqual({ ok: true, msg: "" });

    await adminQuery("select public.set_studio_suspension($1,'suspend','Machine switch proof',$2,'operator@harness.local',$3)", [A.studioId, randomUUID(), randomUUID()]);
    const before = await events();

    const readSuspended = await asUser(A.userId, async (q) => (await q(`select * from public.get_studio_machine_choices() where studio_id = $1`, [A.studioId])).rows);
    expect(readSuspended).toEqual([]);
    for (const call of [
      (q: (sql: string, p?: unknown[]) => Promise<unknown>) => q(`select public.set_studio_machine_model($1, $2, false)`, [A.studioId, MODEL]),
      (q: (sql: string, p?: unknown[]) => Promise<unknown>) => q(`select public.set_studio_machine_default($1, $2)`, [A.studioId, MODEL]),
    ]) {
      const r = await attempt(call as never);
      expect(r.ok).toBe(false);
      expect(r.msg).toMatch(/suspended/i);
    }
    expect(await events(), "nothing is recorded for a suspended studio").toBe(before);
  });
});
