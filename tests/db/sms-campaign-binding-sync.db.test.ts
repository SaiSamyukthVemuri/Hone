import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminQuery, asRole, closePool, seedStudio, type SeededStudio } from "./helpers/harness";

// HON-93 slice 3, the SQL side of lib/sms/campaign-binding-sync.ts: the caller records with the checked_at it READ, and 0229 refuses a
// write whose checked_at is stale (binding_changed), so two overlapping checks cannot overwrite each other's newer answer. A recorded
// downgrade then takes the sender away from 0423. Calls are made as service_role, exactly as the caller makes them.

const PHONE = "+15555550411";
const MG = "MG" + "4".repeat(32);
const QE = "QE" + "5".repeat(32);

let S: SeededStudio;
let senderId: string;

const record = (status: string, expectedCheckedAt: string | null) =>
  asRole("service_role", (q) =>
    q(
      `select * from public.record_studio_sms_campaign_binding($1, $2, $3, $4, $5, $6, 'evidence', $7)`,
      [S.studioId, senderId, PHONE, MG, status === "none" ? null : QE, status, expectedCheckedAt],
    ),
  ).then((r) => r.rows[0] as { result: string; binding_id: string | null });

const checkedAt = async (): Promise<string | null> => {
  const st = await asRole("service_role", (q) => q(`select public.get_live_studio_sms_sender_registration_state($1) as s`, [S.studioId]));
  const b = (st.rows[0].s.campaign_bindings as Array<{ sender_id: string; checked_at: string }>).find((x) => x.sender_id === senderId);
  return b?.checked_at ?? null;
};

const resolve = async () =>
  (await asRole("service_role", (q) => q(`select * from public.resolve_approved_studio_sms_sender($1)`, [S.studioId]))).rows;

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
