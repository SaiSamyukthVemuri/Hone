import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { adminQuery, adminTx, asRole, closePool, seedStudio, type SeededStudio, type UserQuery } from "./helpers/harness";

const UP = readFileSync("supabase/migrations/0464_studio_sms_customer_profile.sql", "utf8");
const DOWN = readFileSync("supabase/rollbacks/0464_studio_sms_customer_profile.down.sql", "utf8");
const bu = () => `BU${randomUUID().replace(/-/g, "")}`;
const customerId = (sid: string) => `tri1.us1.trusthub.AC${"0".repeat(32)}.customer.${sid}`;
const inner = (sql: string) => sql.replace(/^begin;$/m, "").replace(/^commit;$/m, "");
const ROLLBACK = new Error("rollback");
const asService = <T>(fn: (q: UserQuery) => Promise<T>): Promise<T> =>
  adminTx(async (q) => {
    await q("set local role service_role");
    return fn(q);
  });
const table = async (q: UserQuery) => (await q(`select to_regclass('public.studio_sms_customer_profiles') as t`)).rows[0].t;
const record = async (studioId: string | null, id: string | null, status: string | null, version: string | null = null) =>
  (await asService((q) => q(`select public.record_studio_sms_customer_profile($1, $2, $3, $4) as r`, [studioId, id, status, version]))).rows[0].r as string;
const row = async (studioId: string) =>
  (await asRole("service_role", (q) => q(`select customer_profile_sid, customer_id, status, updated_at::text as version from public.studio_sms_customer_profiles where studio_id = $1`, [studioId]))).rows[0];

let A: SeededStudio, B: SeededStudio;
const SID_A = bu();
const SID_B = bu();

beforeAll(async () => {
  [A, B] = await Promise.all(["a", "b"].map((n) => seedStudio(`hon219-0464-${n}`)));
});
afterAll(async () => {
  await adminQuery(`delete from public.studio_sms_customer_profiles where studio_id = any($1::uuid[])`, [[A.studioId, B.studioId]]).catch(() => {});
  await closePool();
});

describe("0464: a studio's own secondary customer profile", () => {
  it("no browser role reads the table or calls the writer, and service_role cannot write the table directly", async () => {
    for (const role of ["anon", "authenticated"] as const) {
      await expect(asRole(role, (q) => q(`select * from public.studio_sms_customer_profiles`))).rejects.toThrow(/permission denied/);
      await expect(asRole(role, (q) => q(`select public.record_studio_sms_customer_profile(null, null, null, null)`))).rejects.toThrow(/permission denied/);
    }
    await expect(
      asRole("service_role", (q) =>
        q(`insert into public.studio_sms_customer_profiles (studio_id, customer_profile_sid, customer_id, status) values ($1, $2, $3, 'approved')`, [A.studioId, SID_A, customerId(SID_A)]),
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it("refuses malformed input and an unknown studio without writing", async () => {
    expect(await record(A.studioId, "BU123", "draft")).toBe("invalid_input");
    expect(await record(A.studioId, customerId(SID_A), "twilio-approved")).toBe("invalid_input");
    expect(await record(randomUUID(), customerId(SID_A), "draft")).toBe("studio_not_found");
    expect(await row(A.studioId)).toBeUndefined();
  });

  it("records the profile, then each new status once", async () => {
    expect(await record(A.studioId, customerId(SID_A), "draft")).toBe("recorded");
    expect(await row(A.studioId)).toEqual({ version: expect.any(String), customer_profile_sid: SID_A, customer_id: customerId(SID_A), status: "draft" });
    const version = (await row(A.studioId)).version;
    expect(await record(A.studioId, customerId(SID_A), "draft", version)).toBe("unchanged");
    expect(await record(A.studioId, customerId(SID_A), "approved", version)).toBe("recorded");
    expect(await record(A.studioId, customerId(SID_A), "pending_review", version)).toBe("conflict");
    expect((await row(A.studioId)).status).toBe("approved");
  });

  it("never replaces a studio's profile with another, and never gives one studio's profile to another", async () => {
    expect(await record(A.studioId, customerId(SID_B), "approved")).toBe("profile_changed");
    expect(await record(B.studioId, customerId(SID_A), "draft")).toBe("profile_taken");
    expect((await row(A.studioId)).customer_profile_sid).toBe(SID_A);
    expect(await row(B.studioId)).toBeUndefined();
  });

  it("the rollback refuses while a studio holds a profile, and runs down and up cleanly once none does (in one rolled-back transaction)", async () => {
    await expect(
      adminTx(async (q) => {
        await q("savepoint refused");
        await expect(q(inner(DOWN))).rejects.toThrow(/0464 down refused/);
        await q("rollback to savepoint refused");
        await q(`delete from public.studio_sms_customer_profiles where studio_id = any($1::uuid[])`, [[A.studioId, B.studioId]]);
        await q(inner(DOWN));
        expect(await table(q)).toBeNull();
        await q(inner(UP));
        expect(await table(q)).not.toBeNull();
        throw ROLLBACK;
      }),
    ).rejects.toBe(ROLLBACK);
    expect(await adminTx(table)).not.toBeNull();
  });
});
