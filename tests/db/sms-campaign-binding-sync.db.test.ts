import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminQuery, adminTx, closePool, seedStudio, type SeededStudio, type UserQuery } from "./helpers/harness";

/** service_role that COMMITS (asRole always rolls back): how the app's service-role client calls these commands. */
const asService = <T>(fn: (q: UserQuery) => Promise<T>): Promise<T> =>
  adminTx(async (q) => {
    await q("set local role service_role");
    return fn(q);
  });

// HON-93 slice 3, the SQL side of lib/sms/campaign-binding-sync.ts: the caller records with the checked_at it READ, and 0229 refuses a
// write whose checked_at is stale (binding_changed), so two overlapping checks cannot overwrite each other's newer answer. A recorded
// downgrade then takes the sender away from 0423. Calls are made as service_role, exactly as the caller makes them.

const PHONE = "+15555550411";
const MG = "MG" + "4".repeat(32);
const QE = "QE" + "5".repeat(32);

let S: SeededStudio;
let senderId: string;

const record = (status: string, expectedCheckedAt: string | null) =>
  asService((q) =>
    q(
      `select * from public.record_studio_sms_campaign_binding($1, $2, $3, $4, $5, $6, 'evidence', $7)`,
      [S.studioId, senderId, PHONE, MG, status === "none" ? null : QE, status, expectedCheckedAt],
    ),
  ).then((r) => r.rows[0] as { result: string; binding_id: string | null });

const checkedAt = async (): Promise<string | null> => {
  const st = await asService((q) => q(`select public.get_live_studio_sms_sender_registration_state($1) as s`, [S.studioId]));
  const b = (st.rows[0].s.campaign_bindings as Array<{ sender_id: string; checked_at: string }>).find((x) => x.sender_id === senderId);
  return b?.checked_at ?? null;
};

const resolve = async () =>
  (await asService((q) => q(`select * from public.resolve_approved_studio_sms_sender($1)`, [S.studioId]))).rows;

beforeAll(async () => {
  S = await seedStudio("hon93-sync");
  const r = await adminQuery(
    `insert into public.studio_sms_senders
       (studio_id, provider, status, country, claimed_phone_number, phone_number, phone_number_sid,
        messaging_service_sid, provisioning_claim_key, provisioning_claim_at,
        provisioning_claim_by_practitioner_id, provisioning_lease_generation, provisioned_at, last_test_ok_at)
     values ($1,'twilio','active','US',$2,$2,$3,$4,$5,now(),$6,1,now(),now())
     returning id`,
    [S.studioId, PHONE, "PN" + "4".repeat(32), MG, "hone-sms-" + "4".repeat(32), S.practitionerId],
  );
  senderId = r.rows[0].id;
});

afterAll(async () => {
  await adminQuery(`delete from public.studio_sms_senders where studio_id = $1`, [S.studioId]).catch(() => {});
  await closePool();
});

describe("the checked_at the caller read decides whether its write lands", () => {
  it("first check (none read): recorded; the sender is now approved", async () => {
    expect(await checkedAt()).toBeNull();
    expect((await record("verified", null)).result).toBe("recorded");
    expect(await resolve()).toEqual([{ messaging_service_sid: MG, phone_number: PHONE }]);
  });

  it("a stale check (it read 'none' but a binding now exists) is refused and changes nothing", async () => {
    const before = await checkedAt();
    expect((await record("pending", null)).result).toBe("binding_changed");
    expect(await checkedAt()).toBe(before);
    expect(await resolve()).toHaveLength(1);
  });

  it("a stale check with an older checked_at is refused too", async () => {
    expect((await record("failed", "2000-01-01T00:00:00Z")).result).toBe("binding_changed");
    expect(await resolve()).toHaveLength(1);
  });

  it("a current check records a downgrade, and 0423 then resolves nothing (no SMS)", async () => {
    expect((await record("suspended", await checkedAt())).result).toBe("recorded");
    expect(await resolve()).toEqual([]);
  });
});

// Codex P2 (4818552179, 4818552187): 0191 revoked studio_sms_senders from service_role, so the sweep lists studios through 0429's
// studio_sms_campaign_sweep_batch: active senders only, least recently checked first (never checked first), studio ids only.
describe("0429 studio_sms_campaign_sweep_batch", () => {
  const batch = (limit: number) =>
    asService((q) => q(`select studio_id from public.studio_sms_campaign_sweep_batch($1)`, [limit])).then((r) =>
      r.rows.map((x) => x.studio_id as string),
    );

  it("service_role cannot read the senders table directly, and only service_role may execute the batch", async () => {
    await expect(asService((q) => q(`select studio_id from public.studio_sms_senders limit 1`))).rejects.toMatchObject({ code: "42501" });
    for (const [role, allowed] of [["anon", false], ["authenticated", false], ["service_role", true]] as const) {
      const r = await adminQuery(`select has_function_privilege($1, 'public.studio_sms_campaign_sweep_batch(integer)', 'execute') p`, [role]);
      expect(r.rows[0]!.p, role).toBe(allowed);
    }
  });

  it("hands out the least recently ATTEMPTED first (never attempted first), stamps each, and never touches a binding", async () => {
    const fresh = await seedStudio("hon93-sync-batch");
    try {
      await adminQuery(
        `insert into public.studio_sms_senders
           (studio_id, provider, status, country, claimed_phone_number, phone_number, phone_number_sid,
            messaging_service_sid, provisioning_claim_key, provisioning_claim_at,
            provisioning_claim_by_practitioner_id, provisioning_lease_generation, provisioned_at, last_test_ok_at)
         values ($1,'twilio','active','US',$2,$2,$3,$4,$5,now(),$6,1,now(),now())`,
        [fresh.studioId, "+15555550412", "PN" + "6".repeat(32), "MG" + "6".repeat(32), "hone-sms-" + "6".repeat(32), fresh.practitionerId],
      );
      // Isolate from other suites' senders: every other active studio was "attempted" in the future, S two days ago, fresh never.
      await adminQuery(
        `insert into public.studio_sms_campaign_sweep_attempts (studio_id, attempted_at)
         select distinct s.studio_id, now() + interval '1 day' from public.studio_sms_senders s
          where s.status = 'active' and s.studio_id <> all($1::uuid[])
         on conflict (studio_id) do update set attempted_at = excluded.attempted_at`,
        [[S.studioId, fresh.studioId]],
      );
      await adminQuery(
        `insert into public.studio_sms_campaign_sweep_attempts (studio_id, attempted_at) values ($1, now() - interval '2 days')
         on conflict (studio_id) do update set attempted_at = excluded.attempted_at`,
        [S.studioId],
      );
      await adminQuery(`delete from public.studio_sms_campaign_sweep_attempts where studio_id = $1`, [fresh.studioId]);
      const bindingsBefore = (await adminQuery(`select count(*)::int n from public.studio_sms_sender_campaign_bindings`)).rows[0].n;

      expect(await batch(1)).toEqual([fresh.studioId]); // never attempted
      expect(await batch(1)).toEqual([S.studioId]); // oldest attempt
      expect(await batch(1)).toEqual([fresh.studioId]); // both now stamped; fresh's stamp is older
      const stamps = await adminQuery(`select studio_id from public.studio_sms_campaign_sweep_attempts where studio_id = any($1::uuid[]) and attempted_at > now() - interval '1 hour'`, [[S.studioId, fresh.studioId]]);
      expect(stamps.rows).toHaveLength(2);
      expect((await adminQuery(`select count(*)::int n from public.studio_sms_sender_campaign_bindings`)).rows[0].n).toBe(bindingsBefore);
      expect(await batch(0)).toEqual([]);
      await expect(asService((q) => q(`select * from public.studio_sms_campaign_sweep_attempts`))).rejects.toMatchObject({ code: "42501" });
    } finally {
      await adminQuery(`delete from public.studio_sms_campaign_sweep_attempts`).catch(() => {});
      await adminQuery(`delete from public.studio_sms_senders where studio_id = $1`, [fresh.studioId]).catch(() => {});
      await adminQuery(`delete from public.studios where id = $1`, [fresh.studioId]).catch(() => {});
    }
  });
});
