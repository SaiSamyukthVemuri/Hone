import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminQuery, adminTx, closePool, type UserQuery } from "./helpers/harness";
import { act, insure, on, prepare, raw, studio, studios, type Studio } from "./helpers/insurance";

// 0673: a claim stands only on a finished visit. A visit without a chart or a bill has nothing else that keeps it finished.
let s: Studio, plan: string, hour = 0;
beforeAll(async () => { s = await studio("usd"); plan = await insure(s); }, 60_000);
afterAll(async () => { for (const id of studios) await raw(`delete from public.studios where id = $1`, [id]).catch(() => undefined); await closePool(); });

async function finished(): Promise<string> {
  const at = `${on(-1)} ${String(6 + 2 * hour++).padStart(2, "0")}:00-05`;
  const id = (await adminQuery(`insert into public.appointments (studio_id, client_id, practitioner_id, service_id, starts_at, ends_at, status, duration_minutes)
    values ($1,$2,$3,$4,$5::timestamptz,$5::timestamptz + interval '60 minutes','completed',60) returning id`, [s.id, s.client, s.dov, s.service, at])).rows[0].id as string;
  await adminQuery(`insert into public.appointment_audit (appointment_id, studio_id, actor_type, actor_id, actor_practitioner_id, action, details) values ($1,$2,'practitioner',$3,$3::uuid,'marked_complete','{}')`, [id, s.id, s.owner]);
  return id;
}
const revert = async (v: string, q: UserQuery = adminQuery) =>
  (await q(`select public.revert_appointment_outcome($1,$2,$3,'completed','Marked finished by mistake') as code`, [v, s.id, s.ownerUser])).rows[0].code as string;
const state = async (v: string) => (await adminQuery(`select a.status, (select count(*)::int from public.insurance_claims c where c.appointment_id = a.id) as claims from public.appointments a where a.id = $1`, [v])).rows[0];

describe("a finished visit without a chart or a bill", () => {
  it("can be set back while it has no claim", async () => {
    const v = await finished();
    await revert(v);
    expect(await state(v)).toEqual({ status: "confirmed", claims: 0 });
  });
  it("stays finished once a claim is prepared", async () => {
    const v = await finished();
    expect((await prepare(s, v, plan)).result).toBe("saved");
    expect(await revert(v)).toBe("blocked_insurance_claim");
    expect(await state(v)).toEqual({ status: "completed", claims: 1 });
  });
  it("stays finished after the claim is closed, because a closed claim can be opened again", async () => {
    const v = await finished(), c = (await prepare(s, v, plan)).claim_id;
    expect((await act(s, c, "closed", { reason: "Not going on" })).result).toBe("saved");
    expect(await revert(v)).toBe("blocked_insurance_claim");
    expect((await act(s, c, "reopened")).result).toBe("saved");
  });
});

it("a claim prepared while the visit is being set back is refused", async () => {
  const v = await finished();
  let claim: ReturnType<typeof prepare> | undefined;
  await adminTx(async (q) => {
    await revert(v, q);
    claim = prepare(s, v, plan);
    await expect.poll(async () => (await adminQuery(`select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock' and query like '%insurance_prepare_claim%'`)).rows[0].n, { timeout: 10_000 }).toBeGreaterThan(0);
  });
  expect((await claim)?.result).not.toBe("saved");
  expect(await state(v)).toEqual({ status: "confirmed", claims: 0 });
}, 30_000);
