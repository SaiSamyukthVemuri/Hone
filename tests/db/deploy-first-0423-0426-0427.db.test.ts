import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LEGACY } from "@/tests/fixtures/twilio-accounts";
import { checkAppointmentSmsPermission, readSmsPermissionFacts, recordSmsConsent, recordSmsKeyword } from "@/lib/sms/consent-ledger-store";
import { readLegacyStopSender, readStudioSmsPauseState } from "@/lib/sms/studio-pause";
import { resolveStudioSmsSender } from "@/lib/sms/studio-sender";
import { adminQuery, closePool, seedStudio, type SeededStudio, type UserQuery } from "./helpers/harness";
import { baseAppMaySend, baseAppStop, functionSql, inRolledBackTx, rpcOver, seedPhoneClient, sid } from "./helpers/deploy-first";

// #1997 ships 0423, 0426 and 0427 deploy-first-compatible: the application deploys first (with #1941), then 0423, 0426 and 0427 are
// applied in that order. Each state is built inside a rolled-back transaction from the full chain. "#1941's app" is the earlier
// stack code, called with its own argument names; "main" is today's application, which decides from client rows only.

const SHARED = "+16045550100";
const OWN = "+16045550177";
const WORDING = "Text me appointment confirmations and reminders from Hone on behalf of the studio.";
const VERSION = "appointment_sms_consent_v2";
const BOTH = ["appointment_confirmations", "appointment_reminders"] as const;
const chainHas0427 = Boolean((await adminQuery("select to_regproc('public.studio_sms_pause_state') is not null as a")).rows[0]?.a);

let S: SeededStudio;
beforeAll(async () => {
  S = await seedStudio("deploy-first-0423-0426-0427");
});
afterAll(async () => {
  await closePool();
});

async function dropFunctions(q: UserQuery, names: string[]) {
  await q(
    `do $$ declare f regprocedure; begin
       for f in select p.oid::regprocedure from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = any(array[${names.map((n) => `'${n}'`).join(", ")}]) loop
         execute 'drop function ' || f || ' cascade';
       end loop; end $$`,
  );
}
const ADDED_BY_0427 = [
  "studio_sms_pause_state", "set_studio_sms_pause", "studio_sms_paused", "sms_legacy_stop_sender", "studio_sms_shared_fallback_refused",
  "attribute_legacy_sms_stops", "register_sms_platform_number",
];
// The chain with 0423 and 0426 applied and 0427 not: 0427's functions gone, 0423's resolver back.
async function before0427(q: UserQuery) {
  await dropFunctions(q, ADDED_BY_0427);
  await q(functionSql("0423_studio_sms_sender_for_send.sql", "resolve_approved_studio_sms_sender"));
}
// The chain with 0409 and 0410 applied and none of 0423, 0426, 0427: every function they add or replace is gone or back to 0409/0410.
async function before0423(q: UserQuery) {
  await dropFunctions(q, [
    ...ADDED_BY_0427, "resolve_approved_studio_sms_sender", "sms_help_studio_for_number", "sms_phone_hash_set",
    "sms_send_permission_facts", "record_sms_keyword", "sms_stop_event_state", "record_sms_provider_stop", "record_sms_consent",
  ]);
  for (const fn of ["sms_send_permission_facts", "record_sms_keyword", "sms_stop_event_state", "record_sms_provider_stop"]) {
    await q(functionSql("0410_sms_stop_start_ledger.sql", fn));
  }
  await q(functionSql("0409_sms_consent_ledger.sql", "record_sms_consent"));
}

const env = (studioId: string) => ({ TWILIO_FROM_NUMBER: SHARED, HONE_SMS_STUDIO_ALLOWLIST: studioId });
const verdict = (q: UserQuery, c: { id: string; e164: string; consentAt: string | null }, sender: string, rowStopAt: string | null) =>
  checkAppointmentSmsPermission(rpcOver(q) as never, { studioId: S.studioId, clientId: c.id, phone: c.e164, smsType: "reminder_24h", sender, rowConsentAt: c.consentAt, rowStopAt });
const book = (q: UserQuery, c: { id: string; e164: string }, source: "public_booking" | "practitioner_requested") =>
  recordSmsConsent(rpcOver(q) as never, { studioId: S.studioId, clientId: c.id, agreedPhone: c.e164, purposes: BOTH, wordingText: WORDING, wordingVersion: VERSION, source });
const rowStop = async (q: UserQuery, id: string) =>
  ((await q(`select sms_opted_out_at from public.clients where id = $1`, [id])).rows[0]!.sms_opted_out_at as Date | null)?.toISOString() ?? null;
// #1941's own calls (its lib/sms/consent-ledger-store.ts argument names; no hashes, no source).
const book1941 = (q: UserQuery, c: { id: string; e164: string }) =>
  q(
    `select public.record_sms_consent(p_studio_id => $1, p_client_id => $2, p_agreed_phone => $3,
       p_purposes => '{appointment_confirmations,appointment_reminders}'::public.sms_consent_purpose[], p_wording_text => $4, p_wording_version => $5) as n`,
    [S.studioId, c.id, c.e164, WORDING, VERSION],
  ).then((r) => Number(r.rows[0]!.n));
const stop1941 = async (q: UserQuery, sender: string, phone: string) => {
  const messageSid = sid();
  const r = (await q(`select public.record_sms_keyword(p_sender => $1, p_phone => $2, p_kind => 'stop', p_message_sid => $3) as r`, [sender, phone, messageSid])).rows[0]!.r;
  const at = (await q(`select public.sms_stop_event_state(p_message_sid => $1) ->> 'occurred_at' as at`, [messageSid])).rows[0]!.at as string;
  await baseAppStop(q, phone, at);
  return r as string;
};

describe.runIf(chainHas0427)("old_app_new_schema: #1941's app and main on a chain with 0423, 0426 and 0427 applied", () => {
  it("#1941's calls keep resolving: its 6-argument booking writes public_booking rows, its STOP is recorded, its reads answer", async () => {
    await inRolledBackTx(async (q) => {
      const c = await seedPhoneClient(q, S.studioId);
      expect(await book1941(q, c)).toBe(2);
      expect((await q(`select distinct source from public.sms_consent_events where client_id = $1`, [c.id])).rows).toEqual([{ source: "public_booking" }]);
      const facts = (await q(`select public.sms_send_permission_facts(p_studio_id => $1, p_phone => $2) as f`, [S.studioId, c.e164])).rows[0]!.f;
      expect(facts).toMatchObject({ phone: c.e164 });
      expect(await stop1941(q, SHARED, c.e164)).toBe("recorded");
      expect(await baseAppMaySend(q, c.id)).toBe(false);
    });
  });
  it("main decides from the client row only, and no 0423-0427 trigger sits on clients", async () => {
    await inRolledBackTx(async (q) => {
      const triggers = (await q(`select t.tgname from pg_trigger t join pg_proc p on p.oid = t.tgfoid
                                  where t.tgrelid = 'public.clients'::regclass and not t.tgisinternal
                                    and (p.prosrc ilike '%pause%' or p.prosrc ilike '%platform%' or p.prosrc ilike '%sms_keyword_events%')`)).rows;
      expect(triggers).toEqual([]);
      const c = await seedPhoneClient(q, S.studioId);
      expect(await baseAppMaySend(q, c.id)).toBe(true);
      await baseAppStop(q, c.e164, new Date().toISOString());
      expect(await baseAppMaySend(q, c.id)).toBe(false);
    });
  });
});

describe.runIf(chainHas0427)("new_app_old_schema: this branch deployed before 0423, 0426 and 0427 are applied", () => {
  it("0409/0410 only: the shared sender as today, no pause, the booking steps down and a renewal fails closed; STOP still blocks", async () => {
    await inRolledBackTx(async (q) => {
      await before0423(q);
      const admin = rpcOver(q) as never;
      expect(await resolveStudioSmsSender(admin, S.studioId, env(S.studioId))).toEqual({ ok: true, source: "shared", account: LEGACY, messagingServiceSid: null, senderE164: SHARED });
      expect(await readStudioSmsPauseState(admin, S.studioId)).toBe("not_paused");
      expect(await readLegacyStopSender(admin)).toEqual({ ok: true, sender: null });
      const c = await seedPhoneClient(q, S.studioId);
      expect(await book(q, c, "practitioner_requested")).toMatchObject({ ok: false });
      expect((await q(`select count(*)::int as n from public.sms_consent_events where client_id = $1`, [c.id])).rows[0]!.n).toBe(0);
      expect(await book(q, c, "public_booking")).toEqual({ ok: true, rows: 2 });
      expect(await verdict(q, c, SHARED, null)).toEqual({ ok: true });
      expect(await recordSmsKeyword(admin, { sender: SHARED, phone: c.e164, kind: "stop", messageSid: sid() })).toBe("recorded");
      expect(await verdict(q, c, SHARED, null)).toEqual({ ok: false, reason: "stopped" });
      expect((await readSmsPermissionFacts(admin, S.studioId, c.e164)).ok).toBe(true);
    });
  });
  it("0423 and 0426 applied, 0427 not: no studio reads as paused and no legacy sender is named; sending is decided as before", async () => {
    await inRolledBackTx(async (q) => {
      await before0427(q);
      const admin = rpcOver(q) as never;
      expect(await readStudioSmsPauseState(admin, S.studioId)).toBe("not_paused");
      expect(await readLegacyStopSender(admin)).toEqual({ ok: true, sender: null });
      expect(await resolveStudioSmsSender(admin, S.studioId, env(S.studioId))).toEqual({ ok: true, source: "shared", account: LEGACY, messagingServiceSid: null, senderE164: SHARED });
      const c = await seedPhoneClient(q, S.studioId);
      expect(await book(q, c, "practitioner_requested")).toEqual({ ok: true, rows: 2 });
      expect(await verdict(q, c, SHARED, null)).toEqual({ ok: true });
      expect(await recordSmsKeyword(admin, { sender: SHARED, phone: c.e164, kind: "stop", messageSid: sid() })).toBe("recorded");
      expect(await verdict(q, c, SHARED, null)).toEqual({ ok: false, reason: "stopped" });
    });
  });
});

describe.runIf(chainHas0427)("partial_rollout: #1941's app and this branch live at once on the applied chain", () => {
  it("consent booked by #1941's app is sendable by this branch; a client with no consent is sendable by neither", async () => {
    await inRolledBackTx(async (q) => {
      const c = await seedPhoneClient(q, S.studioId);
      expect(await book1941(q, c)).toBe(2);
      expect(await verdict(q, c, SHARED, null)).toEqual({ ok: true });
      const none = await seedPhoneClient(q, S.studioId, { consentAt: null });
      expect(await baseAppMaySend(q, none.id)).toBe(false);
      expect((await verdict(q, none, SHARED, null)).ok).toBe(false);
    });
  });
  it("a STOP #1941's app records on the shared number blocks this branch's shared-number texts and main's", async () => {
    await inRolledBackTx(async (q) => {
      const c = await seedPhoneClient(q, S.studioId);
      expect(await book1941(q, c)).toBe(2);
      await stop1941(q, SHARED, c.e164);
      expect(await verdict(q, c, SHARED, await rowStop(q, c.id))).toEqual({ ok: false, reason: "stopped" });
      expect(await baseAppMaySend(q, c.id)).toBe(false);
    });
  });
  it("a STOP main takes (row only, no ledger row) blocks this branch on every number, the studio's own included", async () => {
    await inRolledBackTx(async (q) => {
      const c = await seedPhoneClient(q, S.studioId);
      expect(await book(q, c, "public_booking")).toEqual({ ok: true, rows: 2 });
      await baseAppStop(q, c.e164, new Date().toISOString());
      for (const sender of [SHARED, OWN]) expect(await verdict(q, c, sender, await rowStop(q, c.id)), sender).toEqual({ ok: false, reason: "stopped" });
    });
  });
});

describe.runIf(chainHas0427)("app_rollback_after_apply: an earlier app over the applied chain, then this branch again", () => {
  it("a renewal this branch recorded is not visible to main (row unchanged), so main texts no one it would not text today", async () => {
    await inRolledBackTx(async (q) => {
      const c = await seedPhoneClient(q, S.studioId, { consentAt: null });
      expect(await book(q, c, "practitioner_requested")).toEqual({ ok: true, rows: 2 });
      expect(await baseAppMaySend(q, c.id)).toBe(false);
      expect(await verdict(q, c, SHARED, null)).toEqual({ ok: true });
    });
  });
  it("a STOP taken while rolled back blocks every number once this branch is back, and START to one number lifts none", async () => {
    await inRolledBackTx(async (q) => {
      const c = await seedPhoneClient(q, S.studioId);
      expect(await book(q, c, "public_booking")).toEqual({ ok: true, rows: 2 });
      await baseAppStop(q, c.e164, new Date().toISOString());
      expect(await recordSmsKeyword(rpcOver(q) as never, { sender: SHARED, phone: c.e164, kind: "start", messageSid: sid() })).not.toBe("restored");
      for (const sender of [SHARED, OWN]) expect(await verdict(q, c, sender, await rowStop(q, c.id)), sender).toEqual({ ok: false, reason: "stopped" });
    });
  });
  it("#1941's app back over 0426: its booking still records and is sendable after this branch returns", async () => {
    await inRolledBackTx(async (q) => {
      const c = await seedPhoneClient(q, S.studioId);
      expect(await book1941(q, c)).toBe(2);
      expect(await verdict(q, c, SHARED, null)).toEqual({ ok: true });
    });
  });
});
