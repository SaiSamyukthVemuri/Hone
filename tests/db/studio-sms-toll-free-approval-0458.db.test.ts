import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { adminQuery, asRole, asUser, closePool, seedStudio, type SeededStudio } from "./helpers/harness";

type Ev = { phone: string; pnSid: string; msgSid: string; claimKey: string };
const digits = () => String(parseInt(randomUUID().replace(/-/g, "").slice(0, 8), 16) % 10000).padStart(4, "0");
const ev = (areaAndExchange: string): Ev => {
  const hex = randomUUID().replace(/-/g, "");
  return { phone: `+1${areaAndExchange}${digits()}`, pnSid: `PN${hex}`, msgSid: `MG${hex}`, claimKey: `hone-sms-${hex}` };
};
const studios: SeededStudio[] = [];
const senderIds = new Map<string, string>();

async function seedSender(s: SeededStudio, e: Ev, status = "active") {
  const r = await adminQuery(
    `insert into public.studio_sms_senders
       (studio_id, provider, status, country, claimed_phone_number, phone_number, phone_number_sid,
        messaging_service_sid, provisioning_claim_key, provisioning_claim_at,
        provisioning_claim_by_practitioner_id, provisioning_lease_generation, provisioned_at, last_test_ok_at)
     values ($1,'twilio',$2,'US',$3,$3,$4,$5,$6,now(),$7,1, now(), now())
     returning id`,
    [s.studioId, status, e.phone, e.pnSid, e.msgSid, e.claimKey, s.practitionerId],
  );
  senderIds.set(s.studioId, r.rows[0].id);
}
async function register(s: SeededStudio, phone: string, status: string, missing: string | null = null) {
  const kind = /^\+1(800|833|844|855|866|877|888)/.test(phone) ? "toll_free_verification" : "us_10dlc";
  await adminQuery(
    `insert into public.studio_sms_sender_registrations (studio_id, sender_id, phone_number, kind, status, missing_information)
     values ($1,$2,$3,$4,$5,$6)
     on conflict (sender_id, phone_number, kind) do update set status = excluded.status, missing_information = excluded.missing_information`,
    [s.studioId, senderIds.get(s.studioId), phone, kind, status, missing],
  );
}
async function bindVerified(s: SeededStudio, e: Ev) {
  await adminQuery(
    `insert into public.studio_sms_sender_campaign_bindings
       (studio_id, sender_id, phone_number, messaging_service_sid, campaign_sid, campaign_status, context, checked_at, verified_at)
     values ($1,$2,$3,$4,$5,'verified','evidence', now(), now())`,
    [s.studioId, senderIds.get(s.studioId), e.phone, e.msgSid, "QE" + "9".repeat(32)],
  );
}
const resolve = async (s: SeededStudio) =>
  (await asRole("service_role", (q) => q(`select * from public.resolve_approved_studio_sms_sender($1)`, [s.studioId]))).rows;
const record = async (s: SeededStudio, phone: string, status: string, missing: string | null) => {
  const prev = (
    await adminQuery(
      `select updated_at::text as updated_at from public.studio_sms_sender_registrations where sender_id = $1 and phone_number = $2`,
      [senderIds.get(s.studioId), phone],
    )
  ).rows[0]?.updated_at ?? null;
  return (
    await adminQuery(`select result from public.record_studio_sms_sender_registration($1, $2, $3, $4, $5, null, $6)`, [
      s.studioId,
      senderIds.get(s.studioId),
      phone,
      status,
      missing,
      prev,
    ])
  ).rows[0]!.result as string;
};

const TF_OK = ev("844555");
const TF_PENDING = ev("855555");
const TF_OTHER_NUMBER = ev("866555");
const TF_NOT_ACTIVE = ev("877555");
const TF_PAUSED = ev("888555");
const TF_BOTH = ev("833555");
const LOCAL = ev("212555");
const TF_WRITER = ev("800555");
let OK: SeededStudio, PENDING: SeededStudio, OTHER: SeededStudio, NOT_ACTIVE: SeededStudio, PAUSED: SeededStudio;
let BOTH: SeededStudio, LOCAL_S: SeededStudio, WRITER: SeededStudio;

beforeAll(async () => {
  [OK, PENDING, OTHER, NOT_ACTIVE, PAUSED, BOTH, LOCAL_S, WRITER] = await Promise.all(
    ["tf-ok", "tf-pending", "tf-other", "tf-inactive", "tf-paused", "tf-both", "tf-local", "tf-writer"].map((n) => seedStudio(`hon219-${n}`)),
  );
  studios.push(OK, PENDING, OTHER, NOT_ACTIVE, PAUSED, BOTH, LOCAL_S, WRITER);
  await seedSender(OK, TF_OK);
  await register(OK, TF_OK.phone, "approved");
  await seedSender(PENDING, TF_PENDING);
  await register(PENDING, TF_PENDING.phone, "pending");
  await seedSender(OTHER, TF_OTHER_NUMBER);
  await register(OTHER, ev("866555").phone, "approved");
  await seedSender(NOT_ACTIVE, TF_NOT_ACTIVE, "suspended");
  await register(NOT_ACTIVE, TF_NOT_ACTIVE.phone, "approved");
  await seedSender(PAUSED, TF_PAUSED);
  await register(PAUSED, TF_PAUSED.phone, "approved");
  await adminQuery(`select public.set_studio_sms_pause($1, true, 'ops-handle', 'carrier complaint')`, [PAUSED.studioId]);
  await seedSender(BOTH, TF_BOTH);
  await register(BOTH, TF_BOTH.phone, "approved");
  await bindVerified(BOTH, TF_BOTH);
  await seedSender(LOCAL_S, LOCAL);
  await register(LOCAL_S, LOCAL.phone, "approved");
  await seedSender(WRITER, TF_WRITER);
});
afterAll(async () => {
  await adminQuery(`select public.set_studio_sms_pause($1, false, 'ops-handle', 'test cleanup')`, [PAUSED.studioId]).catch(() => {});
  await adminQuery(`delete from public.studio_sms_senders where studio_id = any($1::uuid[])`, [studios.map((s) => s.studioId)]).catch(() => {});
  await closePool();
});

describe("0458: an approved toll-free verification approves that sender", () => {
  it("an active toll-free sender whose own number is verified resolves to its Messaging Service and number", async () => {
    expect(await resolve(OK)).toEqual([{ messaging_service_sid: TF_OK.msgSid, phone_number: TF_OK.phone }]);
  });
  it("a verification still in review resolves to nothing, so the studio has no approved sender", async () => {
    expect(await resolve(PENDING)).toEqual([]);
  });
  it("a verification recorded for another number proves nothing about the number the sender holds", async () => {
    expect(await resolve(OTHER)).toEqual([]);
  });
  it("a sender that is not active resolves to nothing even with an approved verification", async () => {
    expect(await resolve(NOT_ACTIVE)).toEqual([]);
  });
  it("an operator pause still takes an approved toll-free sender away", async () => {
    expect(await resolve(PAUSED)).toEqual([]);
  });
  it("a toll-free sender that also has a verified campaign binding resolves exactly once", async () => {
    expect(await resolve(BOTH)).toEqual([{ messaging_service_sid: TF_BOTH.msgSid, phone_number: TF_BOTH.phone }]);
  });
  it("a local number is still approved only by its campaign: an approved 10DLC registration alone resolves to nothing", async () => {
    expect(await resolve(LOCAL_S)).toEqual([]);
  });
  it("never returns another studio's sender", async () => {
    expect(JSON.stringify(await resolve(OK))).not.toContain(TF_BOTH.phone);
  });
  it("a verification that is later rejected takes the sender away at once", async () => {
    await register(OK, TF_OK.phone, "rejected");
    expect(await resolve(OK)).toEqual([]);
    await register(OK, TF_OK.phone, "approved");
    expect(await resolve(OK)).toHaveLength(1);
  });
});

describe("0458: a rejected registration may carry its reason", () => {
  it("the writer records a rejection with its reason, and the studio owner reads it", async () => {
    expect(await record(WRITER, TF_WRITER.phone, "rejected", "codes 30485")).toBe("recorded");
    const row = (
      await asUser(WRITER.userId, (q) =>
        q(`select status, missing_information from public.studio_sms_sender_registrations where studio_id = $1`, [WRITER.studioId]),
      )
    ).rows;
    expect(row).toEqual([{ status: "rejected", missing_information: "codes 30485" }]);
  });
  it("a rejection without a reason is still accepted, and clears the earlier reason", async () => {
    expect(await record(WRITER, TF_WRITER.phone, "rejected", null)).toBe("recorded");
    const row = (
      await adminQuery(`select status, missing_information from public.studio_sms_sender_registrations where sender_id = $1`, [
        senderIds.get(WRITER.studioId),
      ])
    ).rows;
    expect(row).toEqual([{ status: "rejected", missing_information: null }]);
  });
  it("requires_information must still say what is missing", async () => {
    expect(await record(WRITER, TF_WRITER.phone, "requires_information", null)).toBe("invalid_input");
  });
  it.each(["approved", "pending", "suspended"])("%s may not carry text", async (status) => {
    expect(await record(WRITER, TF_WRITER.phone, status, "codes 30485")).toBe("invalid_input");
  });
  it("the table refuses text on an approved row written around the writer", async () => {
    await expect(register(WRITER, TF_WRITER.phone, "approved", "codes 30485")).rejects.toMatchObject({ code: "23514" });
  });
});

describe("0458: grants", () => {
  it.each([
    [`select * from public.resolve_approved_studio_sms_sender($1)`, () => [OK.studioId]],
    [
      `select * from public.record_studio_sms_sender_registration($1, $2, $3, 'pending', null, null, null)`,
      () => [WRITER.studioId, senderIds.get(WRITER.studioId), TF_WRITER.phone],
    ],
  ])("%s is executable by service_role only", async (sql, args) => {
    for (const role of ["anon", "authenticated"] as const) {
      await expect(asRole(role, (q) => q(sql, args()))).rejects.toMatchObject({ code: "42501" });
    }
  });
});
