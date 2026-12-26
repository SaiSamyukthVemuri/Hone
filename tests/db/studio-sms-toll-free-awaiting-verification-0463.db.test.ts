import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { adminQuery, adminTx, asRole, closePool, type SeededStudio, type UserQuery } from "./helpers/harness";
import { givePlan } from "./helpers/shared-texting";
import { seedStudioWithTwilioAccount as seedStudio } from "./helpers/twilio-account";

type Ev = { phone: string; pnSid: string; msgSid: string; claimKey: string };
const digits = () => String(parseInt(randomUUID().replace(/-/g, "").slice(0, 8), 16) % 10000).padStart(4, "0");
const ev = (areaAndExchange: string): Ev => {
  const hex = randomUUID().replace(/-/g, "");
  return { phone: `+1${areaAndExchange}${digits()}`, pnSid: `PN${hex}`, msgSid: `MG${hex}`, claimKey: `hone-sms-${hex}` };
};
const studios: SeededStudio[] = [];
const UP = readFileSync("supabase/migrations/0463_studio_sms_toll_free_awaiting_verification.sql", "utf8");
const DOWN = readFileSync("supabase/rollbacks/0463_studio_sms_toll_free_awaiting_verification.down.sql", "utf8");
const inner = (sql: string) => sql.replace(/^begin;$/m, "").replace(/^commit;$/m, "");
const fnExists = async (q: UserQuery, name: string) =>
  (await q(`select count(*)::int as n from pg_proc where pronamespace = 'public'::regnamespace and proname = $1`, [name])).rows[0].n as number;
const asService = <T>(fn: (q: UserQuery) => Promise<T>): Promise<T> =>
  adminTx(async (q) => {
    await q("set local role service_role");
    return fn(q);
  });
const ROLLBACK = new Error("rollback");

async function seedProvisioning(s: SeededStudio, e: Ev): Promise<string> {
  const r = await adminQuery(
    `insert into public.studio_sms_senders
       (studio_id, provider, status, country, claimed_phone_number, provisioning_claim_key, provisioning_claim_at,
        provisioning_claim_by_practitioner_id, provisioning_lease_generation)
     values ($1,'twilio','provisioning','US',$2,$3,now(),$4,1)
     returning id`,
    [s.studioId, e.phone, e.claimKey, s.practitionerId],
  );
  return r.rows[0].id as string;
}
const park = async (s: SeededStudio, e: Ev, generation = 1) =>
  (
    await asService((q) =>
      q(`select public.park_studio_sms_toll_free_for_verification($1, $2, $3, $4, $5, $6) as r`, [s.studioId, e.claimKey, generation, e.phone, e.pnSid, e.msgSid]),
    )
  ).rows[0].r as string;
const activate = async (s: SeededStudio, senderId: string, phone: string) =>
  (await asService((q) => q(`select public.activate_verified_studio_sms_sender($1, $2, $3) as r`, [s.studioId, senderId, phone]))).rows[0].r as string;
const register = (s: SeededStudio, senderId: string, phone: string, status: string) =>
  adminQuery(
    `insert into public.studio_sms_sender_registrations (studio_id, sender_id, phone_number, kind, status)
     values ($1,$2,$3,'toll_free_verification',$4)
     on conflict (sender_id, phone_number, kind) do update set status = excluded.status`,
    [s.studioId, senderId, phone, status],
  );
const sender = async (id: string) =>
  (await adminQuery(`select status, last_test_ok_at, carrier_verified_at, phone_number from public.studio_sms_senders where id = $1`, [id])).rows[0];
const resolve = async (s: SeededStudio) =>
  (await asRole("service_role", (q) => q(`select * from public.resolve_approved_studio_sms_sender($1)`, [s.studioId]))).rows;

let FLOW: SeededStudio, LOCAL_S: SeededStudio, FENCE: SeededStudio;
const TF = ev("844555");
const LOCAL = ev("212555");
const TF_FENCE = ev("855555");
let flowId: string;

beforeAll(async () => {
  [FLOW, LOCAL_S, FENCE] = await Promise.all(["flow", "local", "fence"].map((n) => seedStudio(`hon219-0463-${n}`)));
  studios.push(FLOW, LOCAL_S, FENCE);
  await givePlan(FLOW);
  flowId = await seedProvisioning(FLOW, TF);
  await seedProvisioning(LOCAL_S, LOCAL);
  await seedProvisioning(FENCE, TF_FENCE);
});
afterAll(async () => {
  await adminQuery(`delete from public.studio_sms_senders where studio_id = any($1::uuid[])`, [studios.map((s) => s.studioId)]).catch(() => {});
  await closePool();
});

describe("0463: a toll-free number waits for its verification, then starts on its approval", () => {
  it("only service_role may call the two writers", async () => {
    for (const role of ["anon", "authenticated"] as const) {
      await expect(asRole(role, (q) => q(`select public.park_studio_sms_toll_free_for_verification(null, null, null, null, null, null)`))).rejects.toThrow(/permission denied/);
      await expect(asRole(role, (q) => q(`select public.activate_verified_studio_sms_sender(null, null, null)`))).rejects.toThrow(/permission denied/);
    }
  });

  it("a local number cannot be parked, and a stale lease generation is refused without writing", async () => {
    expect(await park(LOCAL_S, LOCAL)).toBe("not_toll_free");
    expect(await park(FENCE, TF_FENCE, 2)).toBe("lease_lost");
  });

  it("park records the resources and moves to awaiting_verification with no test text; a replay is idempotent", async () => {
    expect(await park(FLOW, TF)).toBe("awaiting_verification");
    const row = await sender(flowId);
    expect(row).toMatchObject({ status: "awaiting_verification", last_test_ok_at: null, carrier_verified_at: null, phone_number: TF.phone });
    expect(await park(FLOW, TF)).toBe("already_awaiting");
  });

  it("the sweep batch hands out a studio waiting for verification", async () => {
    const picked = (await asRole("service_role", (q) => q(`select studio_id from public.studio_sms_campaign_sweep_batch(500)`))).rows.map((r) => r.studio_id);
    expect(picked).toContain(FLOW.studioId);
  });

  it("no direct write can make it active without proof", async () => {
    await expect(adminQuery(`update public.studio_sms_senders set status = 'active' where id = $1`, [flowId])).rejects.toThrow(/active_readiness_check/);
  });

  it("pending: activation refuses, and the resolver returns nothing", async () => {
    await register(FLOW, flowId, TF.phone, "pending");
    expect(await activate(FLOW, flowId, TF.phone)).toBe("not_approved");
    expect(await resolve(FLOW)).toEqual([]);
  });

  it("activation refuses another sender or number", async () => {
    expect(await activate(FLOW, randomUUID(), TF.phone)).toBe("sender_changed");
    expect(await activate(FLOW, flowId, ev("866555").phone)).toBe("sender_changed");
  });

  it("approved: activation stamps carrier_verified_at, the sender is active, and the resolver returns its number", async () => {
    await register(FLOW, flowId, TF.phone, "approved");
    expect(await activate(FLOW, flowId, TF.phone)).toBe("activated");
    const row = await sender(flowId);
    expect(row.status).toBe("active");
    expect(row.carrier_verified_at).not.toBeNull();
    expect(row.last_test_ok_at).toBeNull();
    expect(await resolve(FLOW)).toEqual([{ messaging_service_sid: TF.msgSid, phone_number: TF.phone }]);
    expect(await activate(FLOW, flowId, TF.phone)).toBe("already_active");
  });

  it("carrier_verified_at is write-once, and a later rejection takes the sender away without changing it", async () => {
    await expect(adminQuery(`update public.studio_sms_senders set carrier_verified_at = now() + interval '1 day' where id = $1`, [flowId])).rejects.toThrow(/recorded once/);
    await register(FLOW, flowId, TF.phone, "rejected");
    expect(await resolve(FLOW)).toEqual([]);
    expect((await sender(flowId)).status).toBe("active");
  });

  it("the rollback refuses while a sender depends on 0463, and runs down and up cleanly once none does (in one rolled-back transaction)", async () => {
    await expect(
      adminTx(async (q) => {
        await q("savepoint refused");
        await expect(q(inner(DOWN))).rejects.toThrow(/0463 down refused: a sender is active on its carrier approval alone/);
        await q("rollback to savepoint refused");
        await q(`update public.studio_sms_senders set status = 'suspended' where id = $1`, [flowId]);
        await q("savepoint suspended_sender");
        await expect(q(inner(DOWN))).rejects.toThrow(/0463 down refused: a suspended sender depends on carrier approval/);
        await q("rollback to savepoint suspended_sender");
        await q(`update public.studio_sms_senders set status = 'active' where id = $1`, [flowId]);
        expect(await fnExists(q, "activate_verified_studio_sms_sender")).toBe(1);
        await q(`delete from public.studio_sms_senders where studio_id = any($1::uuid[])`, [studios.map((x) => x.studioId)]);
        await q(inner(DOWN));
        expect(await fnExists(q, "activate_verified_studio_sms_sender")).toBe(0);
        expect(await fnExists(q, "park_studio_sms_toll_free_for_verification")).toBe(0);
        await q(inner(UP));
        expect(await fnExists(q, "activate_verified_studio_sms_sender")).toBe(1);
        expect(await fnExists(q, "park_studio_sms_toll_free_for_verification")).toBe(1);
        throw ROLLBACK;
      }),
    ).rejects.toBe(ROLLBACK);
    expect(await adminTx((q) => fnExists(q, "activate_verified_studio_sms_sender"))).toBe(1);
  });
});
