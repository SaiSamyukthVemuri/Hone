import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { syncCampaignBindings } from "@/lib/sms/campaign-binding-sync";
import { checkAppointmentSmsPermission, recordSmsConsent } from "@/lib/sms/consent-ledger-store";
import { resolveHelpReplyStudio } from "@/lib/sms/help-reply-studio";
import { createOwnerConsentRecorder } from "@/lib/sms/owner-consent";
import { createTestVerificationStore } from "@/lib/sms/test-phone-verification";
import { randomNanpTestNumber } from "../../e2e/helpers/nanp-test-number";
import { adminQuery, closePool, seedStudio, type SeededStudio, type UserQuery } from "./helpers/harness";
import { baseAppMaySend, baseAppStop, functionSql, inRolledBackTx, rpcOver, seedPhoneClient, sid } from "./helpers/deploy-first";

// #2012 ships 0429 deploy-first-compatible: the picker deploys first, then 0429 is applied. Each state is built inside a rolled-back
// transaction from the full chain. "#1997's app" is the earlier stack code; it calls only sms_help_studio_for_number of what 0429 touches.

const SHARED = "+16045550100";
const chainHas0429 = Boolean((await adminQuery("select to_regproc('public.record_studio_sms_sender_owner_consent') is not null as a")).rows[0]?.a);
const hex = () => randomUUID().replace(/-/g, "");

let S: SeededStudio;
beforeAll(async () => {
  S = await seedStudio("deploy-first-0429");
});
afterAll(async () => {
  await closePool();
});

// The chain without 0429: every function it adds is gone, and the HELP lookup is 0426's.
async function before0429(q: UserQuery) {
  await q(
    `do $$ declare f regprocedure; begin
       for f in select p.oid::regprocedure from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = any(array[
         'record_studio_sms_sender_owner_consent', 'start_studio_sms_test_verification', 'pending_studio_sms_test_verification',
         'approve_studio_sms_test_verification', 'consume_studio_sms_test_verification', 'purge_expired_studio_sms_test_verifications',
         'studio_sms_campaign_sweep_batch']) loop
         execute 'drop function ' || f;
       end loop; end $$`,
  );
  await q(functionSql("0426_sms_consent_renewal.sql", "sms_help_studio_for_number"));
}
async function activeSender(q: UserQuery): Promise<string> {
  const phone = randomNanpTestNumber("555");
  await q(
    `insert into public.studio_sms_senders
       (studio_id, provider, status, country, claimed_phone_number, phone_number, phone_number_sid, messaging_service_sid,
        provisioning_claim_key, provisioning_claim_at, provisioning_claim_by_practitioner_id, provisioning_lease_generation, provisioned_at, last_test_ok_at)
     values ($1, 'twilio', 'active', 'CA', $2, $2, $3, $4, $5, now(), $6, 1, now(), now())`,
    [S.studioId, phone, `PN${hex()}`, `MG${hex()}`, `hone-sms-${hex()}`, S.practitionerId],
  );
  return phone;
}
const ownerConsent = (q: UserQuery) =>
  createOwnerConsentRecorder(rpcOver(q) as never).record({
    studioId: S.studioId, ownerUserId: S.userId, version: "sms_sender_owner_consent_v2",
    text: {
      testText: "Send one test text from this number to the mobile number I entered, which is my own. Message and data rates may apply.",
      clientsOptIn: "My studio is the sender of these texts.",
    },
    acceptedTestText: true, acceptedClientsOptIn: true, action: "select", smsDisplayName: "Deploy First Studio", helpContact: "help@example.com",
  });
const studioName = async (q: UserQuery) => (await q(`select name from public.studios where id = $1`, [S.studioId])).rows[0]!.name as string;
const clientVerdict = (q: UserQuery, c: { id: string; e164: string; consentAt: string | null }, rowStopAt: string | null) =>
  checkAppointmentSmsPermission(rpcOver(q) as never, { studioId: S.studioId, clientId: c.id, phone: c.e164, smsType: "confirmation", sender: SHARED, rowConsentAt: c.consentAt, rowStopAt });
const rowStop = async (q: UserQuery, id: string) =>
  ((await q(`select sms_opted_out_at from public.clients where id = $1`, [id])).rows[0]!.sms_opted_out_at as Date | null)?.toISOString() ?? null;

// Client consent and STOP never read 0429's objects: the same client gets the same answer with and without it.
async function clientAnswers(q: UserQuery) {
  const c = await seedPhoneClient(q, S.studioId);
  const booked = await recordSmsConsent(rpcOver(q) as never, {
    studioId: S.studioId, clientId: c.id, agreedPhone: c.e164, purposes: ["appointment_confirmations"],
    wordingText: "Text me appointment confirmations from the studio.", wordingVersion: "appointment_sms_consent_v3", source: "public_booking",
  });
  const none = await seedPhoneClient(q, S.studioId, { consentAt: null });
  const before = await clientVerdict(q, c, null);
  const noConsent = await clientVerdict(q, none, null);
  await q(`select public.record_sms_keyword(p_sender => $1, p_phone => $2, p_kind => 'stop', p_message_sid => $3)`, [SHARED, c.e164, sid()]);
  await baseAppStop(q, c.e164, new Date().toISOString());
  return { booked, before, noConsent, after: await clientVerdict(q, c, await rowStop(q, c.id)), mainAfter: await baseAppMaySend(q, c.id) };
}
const EXPECTED_CLIENT = {
  booked: { ok: true, rows: 1 },
  before: { ok: true },
  noConsent: { ok: false, reason: "no_consent_for_purpose" },
  after: { ok: false, reason: "stopped" },
  mainAfter: false,
};

describe.runIf(chainHas0429)("old_app_new_schema: #1997's app (and main) on a chain with 0429 applied", () => {
  it("the HELP lookup keeps 0426's arguments and columns; #1997's call answers the studio's name, and the confirmed one once set", async () => {
    await inRolledBackTx(async (q) => {
      const shape = async () =>
        (await q(`select pg_get_function_identity_arguments(p.oid) as args, pg_get_function_result(p.oid) as result
                    from pg_proc p where p.oid = 'public.sms_help_studio_for_number'::regproc`)).rows[0];
      const live = await shape();
      const phone = await activeSender(q);
      expect(await resolveHelpReplyStudio(rpcOver(q), phone)).toMatchObject({ studioName: expect.any(String), contact: null });
      expect(await ownerConsent(q)).toMatchObject({ ok: true });
      expect(await resolveHelpReplyStudio(rpcOver(q), phone)).toEqual({ studioName: "Deploy First Studio", contact: "help@example.com" });
      await q(functionSql("0426_sms_consent_renewal.sql", "sms_help_studio_for_number"));
      expect(await shape()).toEqual(live);
    });
  });
  it("0429 adds no trigger to a table the earlier apps write (senders, studios, clients)", async () => {
    const rows = (await adminQuery(`select c.relname, t.tgname from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_proc p on p.oid = t.tgfoid
                                     where c.relname in ('studio_sms_senders', 'studios', 'clients') and not t.tgisinternal
                                       and (p.prosrc ilike '%owner_consent%' or p.prosrc ilike '%test_verification%' or p.prosrc ilike '%studio_sms_identities%')`)).rows;
    expect(rows).toEqual([]);
  });
});

describe.runIf(chainHas0429)("new_app_old_schema: the picker deployed before 0429 is applied", () => {
  it("the owner-consent write fails, so the picker claims nothing; the test-number commands and the sweep read fail closed; HELP names the studio", async () => {
    await inRolledBackTx(async (q) => {
      await before0429(q);
      const admin = rpcOver(q) as never;
      expect(await ownerConsent(q)).toEqual({ ok: false });
      const store = createTestVerificationStore(admin);
      expect(await store.start({ studioId: S.studioId, ownerUserId: S.userId, phoneHash: "a".repeat(64), hashKeyId: "k1" })).toEqual({ result: "error" });
      const summary = await syncCampaignBindings({ admin, readerFor: () => ({}) as never });
      expect(summary).toMatchObject({ read_failed: true, checked: 0, recorded: 0 });
      const phone = await activeSender(q);
      expect(await resolveHelpReplyStudio(rpcOver(q), phone)).toEqual({ studioName: await studioName(q), contact: null });
    });
  });
});

describe.runIf(chainHas0429)("partial_rollout: the picker and #1997's app at once, with and without 0429", () => {
  it("a confirmed identity written by the picker is what #1997's HELP call returns; without 0429 there is none and HELP names the studio", async () => {
    await inRolledBackTx(async (q) => {
      const phone = await activeSender(q);
      expect(await ownerConsent(q)).toMatchObject({ ok: true });
      expect(await resolveHelpReplyStudio(rpcOver(q), phone)).toEqual({ studioName: "Deploy First Studio", contact: "help@example.com" });
    });
    await inRolledBackTx(async (q) => {
      await before0429(q);
      const phone = await activeSender(q);
      expect(await resolveHelpReplyStudio(rpcOver(q), phone)).toEqual({ studioName: await studioName(q), contact: null });
    });
  });
});

describe.runIf(chainHas0429)("app_rollback_after_apply: #1997's app over the applied chain", () => {
  it("rows the picker wrote stay private (no API role reads them) and change no send decision", async () => {
    await inRolledBackTx(async (q) => {
      expect(await ownerConsent(q)).toMatchObject({ ok: true });
      for (const role of ["anon", "authenticated", "service_role"]) {
        const r = await q(`select has_table_privilege($1, 'public.studio_sms_sender_owner_consents', 'select') as p`, [role]);
        expect(r.rows[0]!.p, role).toBe(false);
      }
      expect(await clientAnswers(q)).toEqual(EXPECTED_CLIENT);
    });
  });
});

describe.runIf(chainHas0429)("consent and stop_suppression: client consent and STOP answer the same with and without 0429", () => {
  it("with 0429: worded consent sends, no consent refuses, a STOP refuses this app and main", async () => {
    await inRolledBackTx(async (q) => {
      expect(await clientAnswers(q)).toEqual(EXPECTED_CLIENT);
    });
  });
  it("without 0429: the same answers", async () => {
    await inRolledBackTx(async (q) => {
      await before0429(q);
      expect(await clientAnswers(q)).toEqual(EXPECTED_CLIENT);
    });
  });
});
