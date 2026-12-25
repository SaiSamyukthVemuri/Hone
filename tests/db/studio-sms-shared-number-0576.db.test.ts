import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
// These tests prove the shared way for the day a shared number takes further studios; today it takes none.
vi.mock("@/lib/sms/shared-number-account", async (load) => ({ ...(await load<object>()), sharedNumberTakesStudios: () => true }));
vi.unmock("@/lib/sms/studio-country");
import { E2E_SERVICE_ROLE_KEY, E2E_SUPABASE_URL } from "@/e2e/helpers/local-env";
import {
  decideSharedNumberRequest,
  readSharedNumberRequest,
  readSharedNumberSetup,
  requestSharedNumber,
  SHARED_NUMBER_CONSENT_VERSION,
  SHARED_NUMBER_CONSENT_WORDING,
} from "@/lib/sms/shared-number-setup";
import { resolveStudioSmsSender } from "@/lib/sms/studio-sender";
import { adminQuery, asRole, closePool, seedStudio, type SeededStudio, type UserQuery } from "./helpers/harness";
import { inRolledBackTx, rpcOver } from "./helpers/deploy-first";

const UP = readFileSync("supabase/migrations/0576_studio_sms_shared_number_requests.sql", "utf8");
const DOWN = readFileSync("supabase/rollbacks/0576_studio_sms_shared_number_requests.down.sql", "utf8");
const inner = (sql: string) => sql.replace(/^begin;$/m, "").replace(/^commit;$/m, "");
const admin = createClient(E2E_SUPABASE_URL, E2E_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });

const SHARED_FROM = "+16045550163";
const SHARED = { ok: true, source: "shared", account: { owner: "legacy" }, messagingServiceSid: null, senderE164: SHARED_FROM };
const NO_SENDER = { ok: false, reason: "no_active_sender" };
const LISTED_ELSEWHERE = { TWILIO_FROM_NUMBER: SHARED_FROM, HONE_SMS_STUDIO_ALLOWLIST: "33333333-3333-4333-8333-333333333333" };
const TABLE = "studio_sms_shared_number_requests";

const ask = (s: SeededStudio, over: Partial<Parameters<typeof requestSharedNumber>[1]> = {}, db: SupabaseClient = admin) =>
  requestSharedNumber(db, {
    studioId: s.studioId, ownerUserId: s.userId, displayName: "Maple Studio", helpContact: "help@example.test",
    acceptedSharedNumber: true, acceptedClientsOptIn: true, ...over,
  });
const requestId = async (s: SeededStudio) => (await readSharedNumberRequest(admin, s.studioId)).requestId!;
const approve = (id: string) => decideSharedNumberRequest(admin, { requestId: id, decision: "approved", decidedBy: "hone-ops:test" });
const decline = (id: string, reason: string) => decideSharedNumberRequest(admin, { requestId: id, decision: "declined", reason, decidedBy: "hone-ops:test" });
const rows = async (s: SeededStudio) =>
  (await adminQuery(`select status, requested_by, decided_by, decided_at, decline_reason from public.${TABLE} where studio_id = $1 order by requested_at`, [s.studioId])).rows;
const consents = async (s: SeededStudio) =>
  Number((await adminQuery(`select count(*) as n from public.studio_sms_sender_owner_consents where studio_id = $1`, [s.studioId])).rows[0]!.n);
const inTx = (q: UserQuery) => ({ rpc: rpcOver(q).rpc, from: admin.from.bind(admin) }) as unknown as SupabaseClient;
const usStudio = async (name: string) => {
  const s = await seedStudio(name, { verifiedPaymentJurisdiction: false });
  const set = await adminQuery(`select * from public.set_studio_payment_jurisdiction($1,'US','usd',$2,$3,false,$4)`, [
    s.studioId, "fixture:db-harness", "Synthetic verified onboarding pair", `fixture:${name}`,
  ]);
  expect(set.rows[0]?.out_result).toBe("initialized");
  return s;
};

let A: SeededStudio;
let B: SeededStudio;
beforeAll(async () => {
  A = await seedStudio("shared-req-a");
  B = await seedStudio("shared-req-b");
});
afterAll(async () => { await closePool(); });

describe("0576: who may ask, and what is stored", () => {
  it("no role reads or writes the table, no browser role calls a command, and an owner cannot approve", async () => {
    for (const role of ["anon", "authenticated", "service_role"] as const) {
      await expect(asRole(role, (q) => q(`select * from public.${TABLE}`))).rejects.toThrow(/permission denied/);
      await expect(asRole(role, (q) => q(`update public.${TABLE} set status = 'approved'`))).rejects.toThrow(/permission denied/);
    }
    for (const role of ["anon", "authenticated"] as const) {
      await expect(asRole(role, (q) => q(`select public.decide_studio_sms_shared_number(null, 'approved', 'owner', null)`))).rejects.toThrow(/permission denied/);
      await expect(asRole(role, (q) => q(`select public.studio_sms_shared_number_state(null)`))).rejects.toThrow(/permission denied/);
      await expect(
        asRole(role, (q) => q(`select public.request_studio_sms_shared_number(null, null, null, null, null, true, true, null, null)`)),
      ).rejects.toThrow(/permission denied/);
    }
  });

  it("refuses anyone but the studio's active owner, a US studio, a studio with no country, unticked boxes and bad details, writing nothing", async () => {
    expect(await readSharedNumberSetup(admin, A.studioId)).toEqual({ kind: "not_requested" });
    expect(await ask(A, { ownerUserId: B.userId })).toBe("not_owner");
    expect(await ask(A, { ownerUserId: randomUUID() })).toBe("not_owner");
    expect(await ask(await usStudio("shared-req-us"))).toBe("not_canadian");
    expect(await ask(await seedStudio("shared-req-none", { verifiedPaymentJurisdiction: false }))).toBe("not_canadian");
    expect(await ask(A, { acceptedSharedNumber: false })).toBe("not_accepted");
    expect(await ask(A, { acceptedClientsOptIn: false })).toBe("not_accepted");
    expect(await ask(A, { displayName: " " })).toBe("invalid_input");
    expect(await rows(A)).toEqual([]);
    expect(await consents(A)).toBe(0);
  });

  it("stores the exact wording, version, name and contact once, however many times it is sent", async () => {
    const results = await Promise.all([ask(A), ask(A), ask(A)]);
    expect([...results].sort()).toEqual(["already_requested", "already_requested", "requested"]);
    expect(await rows(A)).toEqual([{ status: "awaiting_approval", requested_by: A.userId, decided_by: null, decided_at: null, decline_reason: null }]);
    const stored = (await adminQuery(`select * from public.studio_sms_sender_owner_consents where studio_id = $1`, [A.studioId])).rows;
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ action: "shared", consent_version: SHARED_NUMBER_CONSENT_VERSION });
    expect(Object.values(stored[0]!)).toEqual(expect.arrayContaining(Object.values(SHARED_NUMBER_CONSENT_WORDING)));
    const identity = (await adminQuery(`select sms_display_name, sms_help_contact as help_contact from public.studio_sms_identities where studio_id = $1`, [A.studioId])).rows;
    expect(identity).toEqual([{ sms_display_name: "Maple Studio", help_contact: "help@example.test" }]);
    expect(await readSharedNumberSetup(admin, A.studioId)).toEqual({ kind: "awaiting_approval", requestedAt: expect.any(String) });
    expect(await readSharedNumberSetup(admin, B.studioId)).toEqual({ kind: "not_requested" });
  });
});

describe("0576: Hone answers, and only an approval lets an unlisted studio text", () => {
  it("waiting and declined give no sender; a declined studio corrects and asks again; approval gives the shared number", async () => {
    expect(await resolveStudioSmsSender(admin, A.studioId, LISTED_ELSEWHERE)).toEqual(NO_SENDER);
    const first = await requestId(A);
    expect(await decideSharedNumberRequest(admin, { requestId: first, decision: "declined", reason: " ", decidedBy: "hone-ops:test" })).toBe("invalid_input");
    expect(await decline(first, "The studio name does not match your business.")).toBe("declined");
    expect(await decline(first, "The studio name does not match your business.")).toBe("unchanged");
    expect(await approve(first)).toBe("already_decided");
    expect(await readSharedNumberSetup(admin, A.studioId)).toEqual({ kind: "declined", reason: "The studio name does not match your business." });
    expect(await resolveStudioSmsSender(admin, A.studioId, LISTED_ELSEWHERE)).toEqual(NO_SENDER);

    expect(await ask(A, { displayName: "Maple Electrolysis" })).toBe("requested");
    const second = await requestId(A);
    expect(second).not.toBe(first);
    expect(await approve(second)).toBe("approved");
    expect(await approve(second)).toBe("unchanged");
    expect(await ask(A)).toBe("already_approved");
    expect((await rows(A)).map((r) => [r.status, r.decided_by])).toEqual([["declined", "hone-ops:test"], ["approved", "hone-ops:test"]]);
    expect((await rows(A)).every((r) => r.decided_at !== null)).toBe(true);

    expect(await resolveStudioSmsSender(admin, A.studioId, LISTED_ELSEWHERE)).toEqual(SHARED);
    expect(await resolveStudioSmsSender(admin, B.studioId, LISTED_ELSEWHERE)).toEqual(NO_SENDER);
    expect(await approve(randomUUID())).toBe("not_found");
  });

  it("an approved studio still fails closed when paused, when the list is malformed, and when the sending number is unusable", async () => {
    expect(await resolveStudioSmsSender(admin, A.studioId, { ...LISTED_ELSEWHERE, HONE_SMS_STUDIO_ALLOWLIST: "not-a-uuid" })).toEqual(NO_SENDER);
    expect(await resolveStudioSmsSender(admin, A.studioId, { ...LISTED_ELSEWHERE, TWILIO_FROM_NUMBER: "+442071838750" })).toEqual(NO_SENDER);
    await inRolledBackTx(async (q) => {
      const db = inTx(q);
      expect(await resolveStudioSmsSender(db, A.studioId, LISTED_ELSEWHERE)).toEqual(SHARED);
      expect((await q(`select public.set_studio_sms_pause($1, true, 'hone-ops:test', 'Paused for a test') as r`, [A.studioId])).rows).toHaveLength(1);
      expect(await resolveStudioSmsSender(db, A.studioId, LISTED_ELSEWHERE)).toEqual(NO_SENDER);
    });
  });

  it("a decision is never rewritten or deleted, even by the table's owner; removing the studio removes it", async () => {
    await expect(adminQuery(`update public.${TABLE} set status = 'awaiting_approval', decided_at = null, decided_by = null where studio_id = $1`, [A.studioId])).rejects.toThrow();
    await expect(adminQuery(`delete from public.${TABLE} where studio_id = $1`, [A.studioId])).rejects.toThrow();
    await expect(adminQuery(`truncate public.${TABLE}`)).rejects.toThrow();
    expect(await rows(A)).toHaveLength(2);
  });
});

describe("0576: the listed studio's texting does not change (continuity)", () => {
  const listed = () => ({ TWILIO_FROM_NUMBER: SHARED_FROM, HONE_SMS_STUDIO_ALLOWLIST: B.studioId });
  const withoutMigration = async (q: UserQuery) => { await q(inner(DOWN)); };

  it("no request row, waiting and declined: the same sender each time", async () => {
    expect(await resolveStudioSmsSender(admin, B.studioId, listed())).toEqual(SHARED);
    expect(await ask(B)).toBe("requested");
    expect(await resolveStudioSmsSender(admin, B.studioId, listed())).toEqual(SHARED);
    expect(await decline(await requestId(B), "Already texting through Hone.")).toBe("declined");
    expect(await resolveStudioSmsSender(admin, B.studioId, listed())).toEqual(SHARED);
  });

  it("before the migration: a listed studio keeps its sender, everyone else has none, and nothing can be requested", async () => {
    const C = await seedStudio("shared-req-c");
    await inRolledBackTx(async (q) => {
      await q(`set local session_replication_role = replica`);
      await q(`delete from public.${TABLE}`);
      await q(`delete from public.studio_sms_sender_owner_consents where action = 'shared'`);
      await q(`set local session_replication_role = origin`);
      await withoutMigration(q);
      const db = inTx(q);
      expect(await resolveStudioSmsSender(db, C.studioId, { ...listed(), HONE_SMS_STUDIO_ALLOWLIST: C.studioId })).toEqual(SHARED);
      expect(await resolveStudioSmsSender(db, C.studioId, LISTED_ELSEWHERE)).toEqual(NO_SENDER);
      expect(await readSharedNumberSetup(db, C.studioId)).toEqual({ kind: "not_available" });
      expect(await ask(C, {}, db)).toBe("not_available");
      await q(inner(UP));
      expect(await readSharedNumberSetup(db, C.studioId)).toEqual({ kind: "not_requested" });
      expect(await ask(C, {}, db)).toBe("requested");
    });
  });

  it("the way down refuses while any request is on record", async () => {
    await inRolledBackTx(async (q) => {
      await q("savepoint refused");
      await expect(q(inner(DOWN))).rejects.toThrow(/0576 rollback refused/);
      await q("rollback to savepoint refused");
    });
  });
});

describe("0576: a studio with its own active number", () => {
  it("cannot ask for the shared one", async () => {
    const D = await seedStudio("shared-req-own");
    await inRolledBackTx(async (q) => {
      const hex = () => randomUUID().replace(/-/g, "");
      await q(
        `insert into public.studio_sms_senders
           (studio_id, provider, status, country, claimed_phone_number, phone_number, phone_number_sid, messaging_service_sid,
            provisioning_claim_key, provisioning_claim_at, provisioning_claim_by_practitioner_id, provisioning_lease_generation, provisioned_at, last_test_ok_at)
         values ($1, 'twilio', 'active', 'CA', '+16045550177', '+16045550177', $2, $3, $4, now(), $5, 1, now(), now())`,
        [D.studioId, `PN${hex()}`, `MG${hex()}`, `hone-sms-${hex()}`, D.practitionerId],
      );
      expect(await ask(D, {}, inTx(q))).toBe("has_own_number");
    });
  });
});
