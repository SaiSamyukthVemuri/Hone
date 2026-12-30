import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { HONE_OPEN_ENV, LEGACY, US_STUDIO_ACCOUNT } from "../fixtures/twilio-accounts";
const studioCountry = vi.hoisted(() => ({ now: "US" as "CA" | "US" }));
vi.mock("@/lib/sms/studio-country", () => ({ readStudioSmsCountry: async () => studioCountry.now }));
import { checkAppointmentSmsPermission, recordSmsConsent } from "@/lib/sms/consent-ledger-store";
import { resolveStudioSmsSender } from "@/lib/sms/studio-sender";
import { adminQuery, closePool, seedStudio, type SeededStudio, type UserQuery } from "./helpers/harness";
import { baseAppMaySend, baseAppStop, functionSql, inRolledBackTx, rpcOver, seedPhoneClient, sid } from "./helpers/deploy-first";

// #2213 ships 0458 deploy-first-compatible: the application deploys first, then 0458 is applied. Each state is built inside a
// rolled-back transaction from the full chain. The send path (lib/sms/studio-sender.ts and the consent verdict) is the same code on
// #2012 and #2213, so "#2012's app" on the 0458 chain answers exactly as this branch does; what #2213 adds is the toll-free sweep write.

const SHARED = "+16045550100";
const chainHas0458 = Boolean(
  (await adminQuery(`select pg_get_functiondef('public.resolve_approved_studio_sms_sender'::regproc) ilike '%toll_free_verification%' as a`)).rows[0]?.a,
);
const hex = () => randomUUID().replace(/-/g, "");

let S: SeededStudio;
beforeAll(async () => {
  S = await seedStudio("deploy-first-0458");
});
afterAll(async () => {
  await closePool();
});

// The chain without 0458: 0427's resolver, 0217's registration writer and 0217's check (no text on a rejection), no 0458 trigger.
async function before0458(q: UserQuery) {
  await q(`drop trigger if exists studio_sms_sender_registrations_carry_shared_stops on public.studio_sms_sender_registrations`);
  await q(functionSql("0427_studio_sms_pause_and_shared_sender_stops.sql", "resolve_approved_studio_sms_sender"));
  await q(functionSql("0427_studio_sms_pause_and_shared_sender_stops.sql", "sms_carry_shared_stops"));
  await q(functionSql("0217_studio_sms_sender_registrations.sql", "record_studio_sms_sender_registration"));
  await q(`update public.studio_sms_sender_registrations set missing_information = null where status = 'rejected'`);
  await q(`alter table public.studio_sms_sender_registrations drop constraint studio_sms_sender_registrations_missing_ck`);
  await q(`alter table public.studio_sms_sender_registrations add constraint studio_sms_sender_registrations_missing_ck
             check ((status = 'requires_information') = (missing_information is not null)
                    and (missing_information is null or length(btrim(missing_information)) between 1 and 300))`);
}
// The operator's one-time steps before any studio number is approved (runbook; 0427): list Hone's shared number as a platform number,
// and name it for the pre-stack STOPs if none is named yet. Returns the listed number.
async function listSharedNumber(q: UserQuery): Promise<string> {
  const shared = `+1604555${String(Math.floor(Math.random() * 1e4)).padStart(4, "0")}`;
  await q(`select public.register_sms_platform_number($1, null, 'ops-handle')`, [shared]);
  const named = (await q(`select public.sms_legacy_stop_sender() ->> 'sender' as s`)).rows[0]!.s as string | null;
  if (!named) await q(`select public.attribute_legacy_sms_stops($1, 'ops-handle')`, [shared]);
  return shared;
}
// The studio has texted from the shared number before (what makes a STOP there carry to its own number).
async function textedFromShared(q: UserQuery) {
  await q(`set local session_replication_role = replica`);
  await q(
    `insert into public.sms_outbound_messages (studio_id, purpose, waitlist_entry_id, status, provider_message_sid)
     values ($1, 'waitlist_join_acknowledgement', gen_random_uuid(), 'delivered', $2)`,
    [S.studioId, sid()],
  );
  await q(`set local session_replication_role = origin`);
}
async function tollFreeSender(q: UserQuery): Promise<{ id: string; phone: string; service: string }> {
  const phone = `+1844555${String(Math.floor(Math.random() * 1e4)).padStart(4, "0")}`;
  const service = `MG${hex()}`;
  const id = (
    await q(
      `insert into public.studio_sms_senders
         (studio_id, provider, status, country, claimed_phone_number, phone_number, phone_number_sid, messaging_service_sid,
          provisioning_claim_key, provisioning_claim_at, provisioning_claim_by_practitioner_id, provisioning_lease_generation, provisioned_at, last_test_ok_at)
       values ($1, 'twilio', 'active', 'US', $2, $2, $3, $4, $5, now(), $6, 1, now(), now()) returning id`,
      [S.studioId, phone, `PN${hex()}`, service, `hone-sms-${hex()}`, S.practitionerId],
    )
  ).rows[0]!.id as string;
  return { id, phone, service };
}
const verify = (q: UserQuery, sender: { id: string; phone: string }, status: string) =>
  q(
    `insert into public.studio_sms_sender_registrations (studio_id, sender_id, phone_number, kind, status)
     values ($1, $2, $3, 'toll_free_verification', $4)
     on conflict (sender_id, phone_number, kind) do update set status = excluded.status`,
    [S.studioId, sender.id, sender.phone, status],
  );
// The shared number is asked for as a listed Canadian studio, the toll-free one as a US studio with the US account open.
const resolve = (q: UserQuery, allowlist: string | undefined) => {
  studioCountry.now = allowlist ? "CA" : "US";
  return resolveStudioSmsSender(rpcOver(q) as never, S.studioId, { TWILIO_FROM_NUMBER: SHARED, ...HONE_OPEN_ENV, ...(allowlist ? { HONE_SMS_STUDIO_ALLOWLIST: allowlist } : {}) });
};
const approvedRows = (q: UserQuery) =>
  rpcOver(q)
    .rpc("resolve_approved_studio_sms_sender", { p_studio_id: S.studioId })
    .then((r) => ({ ...r, data: (r.data as Array<{ messaging_service_sid: string; phone_number: string }>).map((x) => ({ messaging_service_sid: x.messaging_service_sid, phone_number: x.phone_number })) }));
const sweepWritesRejection =(q: UserQuery, sender: { id: string; phone: string }) =>
  rpcOver(q).rpc("record_studio_sms_sender_registration", {
    p_studio_id: S.studioId, p_expected_sender_id: sender.id, p_expected_phone: sender.phone, p_status: "rejected",
    p_missing: "30446: business details did not match", p_provider_reference: null, p_expected_updated_at: null,
  });
const verdict = (q: UserQuery, c: { id: string; e164: string; consentAt: string | null }, sender: string, rowStopAt: string | null) =>
  checkAppointmentSmsPermission(rpcOver(q) as never, { studioId: S.studioId, clientId: c.id, phone: c.e164, smsType: "reminder_24h", sender, rowConsentAt: c.consentAt, rowStopAt });
const booked = async (q: UserQuery) => {
  const c = await seedPhoneClient(q, S.studioId);
  const r = await recordSmsConsent(rpcOver(q) as never, {
    studioId: S.studioId, clientId: c.id, agreedPhone: c.e164, purposes: ["appointment_reminders"],
    wordingText: "Text me appointment reminders from the studio.", wordingVersion: "appointment_sms_consent_v3", source: "public_booking",
  });
  expect(r).toEqual({ ok: true, rows: 1 });
  return c;
};
const stopOn = (q: UserQuery, sender: string, phone: string) =>
  q(`select public.record_sms_keyword(p_sender => $1, p_phone => $2, p_kind => 'stop', p_message_sid => $3) as r`, [sender, phone, sid()]);

describe.runIf(chainHas0458)("old_app_new_schema: #2012's app (and main) on a chain with 0458 applied", () => {
  it("an approved toll-free sender resolves through the same resolver call; a pending one does not", async () => {
    await inRolledBackTx(async (q) => {
      await listSharedNumber(q);
      const tf = await tollFreeSender(q);
      await verify(q, tf, "pending");
      expect((await approvedRows(q)).data).toEqual([]);
      await verify(q, tf, "approved");
      expect((await approvedRows(q)).data).toEqual([{ messaging_service_sid: tf.service, phone_number: tf.phone }]);
      expect(await resolve(q, undefined)).toEqual({ ok: true, source: "studio", account: US_STUDIO_ACCOUNT, messagingServiceSid: tf.service, senderE164: tf.phone });
    });
  });
  it("#2012's sweep write of a rejection with no reason (0217's shape) is still recorded", async () => {
    await inRolledBackTx(async (q) => {
      const tf = await tollFreeSender(q);
      const { data, error } = await rpcOver(q).rpc("record_studio_sms_sender_registration", {
        p_studio_id: S.studioId, p_expected_sender_id: tf.id, p_expected_phone: tf.phone, p_status: "rejected",
        p_missing: null, p_provider_reference: null, p_expected_updated_at: null,
      });
      expect(error).toBeNull();
      expect((data as Array<{ result: string }>)[0]!.result).toBe("recorded");
    });
  });
});

describe.runIf(chainHas0458)("new_app_old_schema: this branch deployed before 0458 is applied", () => {
  it("an approved toll-free sender is not approved yet: the studio never texts from it (shared only by the allowlist rule)", async () => {
    await inRolledBackTx(async (q) => {
      await before0458(q);
      const tf = await tollFreeSender(q);
      await verify(q, tf, "approved");
      expect((await approvedRows(q)).data).toEqual([]);
      expect(await resolve(q, S.studioId)).toEqual({ ok: true, source: "shared", account: LEGACY, messagingServiceSid: null, senderE164: SHARED });
    });
  });
  it("the sweep's rejection-with-reason write is refused by 0217's writer (invalid_input, which the sweep counts as refused) and changes nothing", async () => {
    await inRolledBackTx(async (q) => {
      await before0458(q);
      const tf = await tollFreeSender(q);
      await verify(q, tf, "pending");
      const { data, error } = await sweepWritesRejection(q, tf);
      expect(error).toBeNull();
      expect((data as Array<{ result: string }>)[0]!.result).toBe("invalid_input");
      expect((await q(`select status, missing_information from public.studio_sms_sender_registrations where sender_id = $1`, [tf.id])).rows).toEqual([
        { status: "pending", missing_information: null },
      ]);
    });
  });
});

describe.runIf(chainHas0458)("partial_rollout: applied and not applied, with #2012's and #2213's apps on the same resolver", () => {
  it("a STOP standing on the shared number when the toll-free number is approved is carried to it, so it blocks there too", async () => {
    await inRolledBackTx(async (q) => {
      const shared = await listSharedNumber(q);
      await textedFromShared(q);
      const c = await booked(q);
      await stopOn(q, shared, c.e164);
      const tf = await tollFreeSender(q);
      await verify(q, tf, "approved");
      expect(await verdict(q, c, shared, null)).toEqual({ ok: false, reason: "stopped" });
      expect((await q(`select count(*)::int as n from public.sms_keyword_events where sender_e164 = $1 and phone_e164 = $2 and source = 'carried_from_shared'`, [tf.phone, c.e164])).rows[0]!.n).toBe(1);
      expect(await verdict(q, c, tf.phone, null)).toEqual({ ok: false, reason: "stopped" });
    });
  });
});

describe.runIf(chainHas0458)("app_rollback_after_apply: #2012's app back over the applied chain", () => {
  it("the toll-free sender stays approved through the same resolver, and a STOP to it blocks it and stamps the row for main", async () => {
    await inRolledBackTx(async (q) => {
      await listSharedNumber(q);
      const tf = await tollFreeSender(q);
      await verify(q, tf, "approved");
      expect(await resolve(q, undefined)).toMatchObject({ ok: true, source: "studio", account: US_STUDIO_ACCOUNT, senderE164: tf.phone });
      const c = await booked(q);
      expect(await verdict(q, c, tf.phone, null)).toEqual({ ok: true });
      await stopOn(q, tf.phone, c.e164);
      await baseAppStop(q, c.e164, new Date().toISOString());
      expect(await verdict(q, c, tf.phone, null)).toEqual({ ok: false, reason: "stopped" });
      expect(await baseAppMaySend(q, c.id)).toBe(false);
    });
  });
});

describe.runIf(chainHas0458)("consent and stop_suppression: with and without 0458", () => {
  for (const applied of [true, false]) {
    it(`${applied ? "with" : "without"} 0458: no consent refuses, worded consent sends from the resolved number, a STOP to it refuses`, async () => {
      await inRolledBackTx(async (q) => {
        if (!applied) await before0458(q);
        else await listSharedNumber(q);
        const tf = await tollFreeSender(q);
        await verify(q, tf, "approved");
        const r = await resolve(q, applied ? undefined : S.studioId);
        expect(r.ok).toBe(true);
        const from = r.ok ? (r.senderE164 as string) : "";
        expect(from).toBe(applied ? tf.phone : SHARED);
        const none = await seedPhoneClient(q, S.studioId, { consentAt: null });
        expect((await verdict(q, none, from, null)).ok).toBe(false);
        const c = await booked(q);
        expect(await verdict(q, c, from, null)).toEqual({ ok: true });
        await stopOn(q, from, c.e164);
        expect(await verdict(q, c, from, null)).toEqual({ ok: false, reason: "stopped" });
      });
    });
  }
});
