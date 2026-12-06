import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminQuery, asRole, closePool, seedStudio, type SeededStudio } from "./helpers/harness";

// HON-93 / 0423 -- the APPROVED sender a studio's texts leave from.
// Approved = status active AND a verified 0229 campaign binding for the same
// number and Messaging Service. Anything less resolves to nothing (no SMS).

type Ev = { phone: string; pnSid: string; msgSid: string; claimKey: string };
const ev = (n: string, phone: string): Ev => ({
  phone,
  pnSid: "PN" + n.repeat(32).slice(0, 32),
  msgSid: "MG" + n.repeat(32).slice(0, 32),
  claimKey: "hone-sms-" + n.repeat(32).slice(0, 32),
});
const EV_A = ev("a1", "+15555550301");
const EV_B = ev("b1", "+15555550302");
const EV_C = ev("c1", "+15555550303");
const EV_D = ev("d1", "+15555550304");

const studios: SeededStudio[] = [];
const senderIds = new Map<string, string>();

async function seedSender(s: SeededStudio, status: string, e: Ev) {
  const r = await adminQuery(
    `insert into public.studio_sms_senders
       (studio_id, provider, status, country, claimed_phone_number, phone_number, phone_number_sid,
        messaging_service_sid, provisioning_claim_key, provisioning_claim_at,
        provisioning_claim_by_practitioner_id, provisioning_lease_generation, provisioned_at, last_test_ok_at)
     values ($1,'twilio',$2,'CA',$3,$3,$4,$5,$6,now(),$7,1, now(), now())
     returning id`,
    [s.studioId, status, e.phone, e.pnSid, e.msgSid, e.claimKey, s.practitionerId],
  );
  senderIds.set(s.studioId, r.rows[0].id);
}

async function bind(s: SeededStudio, e: Ev, status: string, over: { phone?: string; sid?: string } = {}) {
  const campaign = status === "none" ? null : "QE" + "9".repeat(32);
  await adminQuery(
    `insert into public.studio_sms_sender_campaign_bindings
       (studio_id, sender_id, phone_number, messaging_service_sid, campaign_sid, campaign_status, context, checked_at, verified_at)
     values ($1,$2,$3,$4,$5,$6,'evidence', now(), case when $6 = 'verified' then now() end)`,
    [s.studioId, senderIds.get(s.studioId), over.phone ?? "+1" + e.phone.slice(2), over.sid ?? e.msgSid, campaign, status],
  );
}

const resolve = async (s: SeededStudio) =>
  (await asRole("service_role", (q) =>
    q(`select * from public.resolve_approved_studio_sms_sender($1)`, [s.studioId]),
  )).rows;

let A: SeededStudio, B: SeededStudio, C: SeededStudio, D: SeededStudio, E: SeededStudio;

beforeAll(async () => {
  A = await seedStudio("hon93-a");
  B = await seedStudio("hon93-b");
  C = await seedStudio("hon93-c");
  D = await seedStudio("hon93-d");
  E = await seedStudio("hon93-e");
  studios.push(A, B, C, D, E);
  // A: active + verified. B: active, no binding. C: active, binding pending.
  // D: active, verified binding recorded for ANOTHER number. E: verified binding but sender not active.
  await seedSender(A, "active", EV_A); await bind(A, EV_A, "verified");
  await seedSender(B, "active", EV_B);
  await seedSender(C, "active", EV_C); await bind(C, EV_C, "pending");
  await seedSender(D, "active", EV_D); await bind(D, EV_D, "verified", { phone: "+14165550999" });
  await seedSender(E, "selecting", ev("e1", "+15555550305")); await bind(E, ev("e1", "+15555550305"), "verified");
});

afterAll(async () => {
  await adminQuery(`delete from public.studio_sms_senders where studio_id = any($1::uuid[])`, [studios.map((s) => s.studioId)]).catch(() => {});
  await closePool();
});

describe("approved sender: only active AND campaign-verified resolves", () => {
  it("returns the studio's own Messaging Service AND number", async () => {
    expect(await resolve(A)).toEqual([{ messaging_service_sid: EV_A.msgSid, phone_number: EV_A.phone }]);
  });
  it("active with no campaign binding resolves to nothing", async () => {
    expect(await resolve(B)).toEqual([]);
  });
  it("active with a pending campaign resolves to nothing", async () => {
    expect(await resolve(C)).toEqual([]);
  });
  it("a verified binding for a different number proves nothing about this sender", async () => {
    expect(await resolve(D)).toEqual([]);
  });
  it("a verified campaign on a sender that is not active resolves to nothing", async () => {
    expect(await resolve(E)).toEqual([]);
  });
  it("a binding that stops being verified takes the sender away", async () => {
    await adminQuery(
      `update public.studio_sms_sender_campaign_bindings
          set campaign_status = 'suspended', verified_at = null where sender_id = $1`,
      [senderIds.get(A.studioId)],
    );
    expect(await resolve(A)).toEqual([]);
    await adminQuery(
      `update public.studio_sms_sender_campaign_bindings
          set campaign_status = 'verified', verified_at = now() where sender_id = $1`,
      [senderIds.get(A.studioId)],
    );
    expect(await resolve(A)).toHaveLength(1);
  });
  it("never returns another studio's sender", async () => {
    const rows = await resolve(A);
    expect(JSON.stringify(rows)).not.toContain(EV_B.phone);
  });
});

describe("grants", () => {
  it("is executable by service_role only", async () => {
    const sql = `select * from public.resolve_approved_studio_sms_sender($1)`;
    for (const role of ["anon", "authenticated"] as const) {
      await expect(asRole(role, (q) => q(sql, [A.studioId]))).rejects.toMatchObject({ code: "42501" });
    }
    expect((await asRole("service_role", (q) => q(sql, [A.studioId]))).rowCount).toBe(1);
  });
});

// HON-93 / 0423 -- stamp_explained: the STOP route stamps client rows phone-wide with the ledger STOP's own time. SQL says whether a ledger
// STOP for this phone carries exactly that time (milliseconds). An unexplained stamp must stand (Privacy).
describe("sms_send_permission_facts: stamp_explained", () => {
  const PHONE = "+15555550391";
  const OTHER_PHONE = "+15555550392";
  const NUM_A = "+15555550311";
  const NUM_B = "+15555550312";
  const facts = async (phone: string, stamp: string | null) =>
    (await adminQuery(`select public.sms_send_permission_facts($1, $2, $3::timestamptz) as f`, [A.studioId, phone, stamp])).rows[0]!.f as {
      stamp_explained: boolean;
    };
  const stopTime = async (sender: string, phone: string, kind: string) =>
    String(
      (
        await adminQuery(
          `select date_trunc('milliseconds', occurred_at)::text as t from public.sms_keyword_events
            where sender_e164 = $1 and phone_e164 = $2 and kind = $3 order by seq desc limit 1`,
          [sender, phone, kind],
        )
      ).rows[0]!.t,
    );

  beforeAll(async () => {
    await adminQuery(`select public.record_sms_keyword($1, $2, 'stop', 'SMstampexplained1')`, [NUM_A, PHONE]);
    await adminQuery(`select public.record_sms_keyword($1, $2, 'stop', 'SMstampexplained2')`, [NUM_B, OTHER_PHONE]);
  });

  it("is true when a ledger STOP for this phone carries exactly the stamp's time, whichever number it was sent to", async () => {
    expect((await facts(PHONE, await stopTime(NUM_A, PHONE, "stop"))).stamp_explained).toBe(true);
  });
  it("is false for a stamp the ledger holds no STOP at (the deploy window)", async () => {
    const t = await stopTime(NUM_A, PHONE, "stop");
    const later = String((await adminQuery(`select ($1::timestamptz + interval '5 milliseconds')::text as t`, [t])).rows[0]!.t);
    expect((await facts(PHONE, later)).stamp_explained).toBe(false);
  });
  it("is false when no stamp is passed", async () => {
    expect((await facts(PHONE, null)).stamp_explained).toBe(false);
  });
  it("is false when the matching time belongs to ANOTHER phone's STOP", async () => {
    expect((await facts(PHONE, await stopTime(NUM_B, OTHER_PHONE, "stop"))).stamp_explained).toBe(false);
  });
  it("a START at that time does not explain a stamp", async () => {
    // A START is recorded only against a standing STOP (0410), so the phone needs one first; the stamp is the START's own time.
    await adminQuery(`select public.record_sms_keyword($1, $2, 'stop', 'SMstampexplained4')`, [NUM_A, "+15555550393"]);
    await adminQuery(`select public.record_sms_keyword($1, $2, 'start', 'SMstampexplained5')`, [NUM_A, "+15555550393"]);
    const t = await stopTime(NUM_A, "+15555550393", "start");
    expect((await facts("+15555550393", t)).stamp_explained).toBe(false);
  });
});
