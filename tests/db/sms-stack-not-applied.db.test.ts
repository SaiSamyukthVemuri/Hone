import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { E2E_SERVICE_ROLE_KEY, E2E_SUPABASE_URL } from "@/e2e/helpers/local-env";
import { checkAppointmentSmsPermission, readSmsPermissionFacts, recordSmsConsent, recordSmsKeyword } from "@/lib/sms/consent-ledger-store";
import { lookupPhoneWideSuppression } from "@/lib/sms/phone-suppression-lookup";
import { SMS_STACK_TABLES, classifySmsStackError, rpcAcrossStackSignatures } from "@/lib/sms/stack-objects";
import { readLegacyStopSender, readStudioSmsPauseState } from "@/lib/sms/studio-pause";
import { resolveStudioSmsSender } from "@/lib/sms/studio-sender";
import { adminQuery, closePool, seedStudio, type SeededStudio, type UserQuery } from "./helpers/harness";
import { inRolledBackTx, rpcOver } from "./helpers/deploy-first";

const admin = createClient(E2E_SUPABASE_URL, E2E_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const applied = Boolean((await adminQuery("select to_regproc('public.sms_send_permission_facts') is not null as applied")).rows[0]?.applied);
const senderApplied = Boolean((await adminQuery("select to_regproc('public.resolve_approved_studio_sms_sender') is not null as applied")).rows[0]?.applied);
const pauseApplied = Boolean((await adminQuery("select to_regproc('public.studio_sms_pause_state') is not null as applied")).rows[0]?.applied);
const purgeApplied = Boolean((await adminQuery("select to_regproc('public.purge_expired_studio_sms_test_verifications') is not null as applied")).rows[0]?.applied);
const SHARED_FROM = "+16045550100";
const SERVICE = `MG${"5".repeat(32)}`;

let S: SeededStudio;
let T: SeededStudio;
beforeAll(async () => {
  S = await seedStudio("sms-not-applied-s");
  T = await seedStudio("sms-not-applied-t");
});
afterAll(async () => {
  await closePool();
});

async function client(studio: SeededStudio, opts: { stop?: "twilio_stop" | "practitioner" } = {}) {
  const tail = String(Math.floor(Math.random() * 1e7)).padStart(7, "0");
  const area = String(200 + Math.floor(Math.random() * 700));
  const id = randomUUID();
  await adminQuery(
    `insert into public.clients (id, studio_id, name, phone, sms_consent_at, sms_consent_source, sms_opted_out_at, sms_opt_out_source)
     values ($1, $2, 'Not-applied client', $3, now() - interval '1 day', 'public_booking', case when $4::text is not null then now() end, $4::text)`,
    [id, studio.studioId, `(${area}) ${tail.slice(0, 3)}-${tail.slice(3)}`, opts.stop ?? null],
  );
  return { id, e164: `+1${area}${tail}` };
}

// Runs only on a chain WITHOUT 0409/0410 (main's chain, before apply). CI runs the full chain, where the block below this one runs instead.
describe.runIf(!applied)("before 0409/0410 are applied: the real PostgREST answers, and production's rule", () => {
  it("each stack function, called with #1941's own arguments, and each stack table, reads as not applied", async () => {
    expect(await readSmsPermissionFacts(admin, null, "+16475550123")).toEqual({ ok: false, notApplied: true });
    expect(await recordSmsKeyword(admin, { sender: "+16045550100", phone: "+16475550123", kind: "stop", messageSid: "SMnotapplied" })).toBe("not_applied");
    expect(await recordSmsConsent(admin, { studioId: randomUUID(), clientId: randomUUID(), agreedPhone: "+16475550123", purposes: ["appointment_reminders"], wordingText: "x", wordingVersion: "x", source: "public_booking" })).toMatchObject({ ok: false, notApplied: true });
    for (const table of SMS_STACK_TABLES) {
      const { error } = await admin.from(table).select("*").limit(1);
      expect(classifySmsStackError(error, table), table).toBe("absent");
    }
  });
  it("a function that exists, called with unknown arguments, answers the SAME shape, so only the named stack objects may read as absent", async () => {
    const { error } = await admin.rpc("claim_reminder_sms_send", { p_not_an_argument: 1 });
    expect(error).toMatchObject({ code: "PGRST202", hint: null });
    expect(classifySmsStackError(error, "sms_send_permission_facts")).toBe("other");
  });
  it("a consented client with no STOP may be texted; a STOP stamped on any row for the phone, at any studio, still suppresses", async () => {
    const c = await client(S);
    const base = { studioId: S.studioId, phone: c.e164, smsType: "reminder_24h" as const, rowConsentAt: new Date().toISOString(), rowStopAt: null };
    expect(await checkAppointmentSmsPermission(admin, base)).toEqual({ ok: true, notApplied: true });
    for (const scope of [undefined, "appointment"] as const) {
      expect(await lookupPhoneWideSuppression(admin, c.e164, { scope })).toEqual({ ok: true, suppressed: false });
    }
    for (const stop of ["twilio_stop", "practitioner"] as const) {
      const stamped = await client(T, { stop });
      for (const scope of [undefined, "appointment"] as const) {
        expect(await lookupPhoneWideSuppression(admin, stamped.e164, { scope }), `${stop} ${scope}`).toEqual({ ok: true, suppressed: true });
      }
    }
    expect(await checkAppointmentSmsPermission(admin, { ...base, rowStopAt: new Date().toISOString() })).toEqual({ ok: false, reason: "stopped" });
  });
});

describe.runIf(!senderApplied)("before 0423 is applied (#1997, with or without 0409/0410): a studio keeps production's shared sender", () => {
  it("the resolver reads as not applied and answers the shared sender, in both of production's forms, for a listed studio", async () => {
    expect(await resolveStudioSmsSender(admin, S.studioId, { TWILIO_FROM_NUMBER: SHARED_FROM, HONE_SMS_STUDIO_ALLOWLIST: S.studioId })).toEqual({ ok: true, source: "shared", account: { owner: "legacy" }, messagingServiceSid: null, senderE164: SHARED_FROM });
    expect(await resolveStudioSmsSender(admin, S.studioId, { TWILIO_FROM_NUMBER: SHARED_FROM, TWILIO_MESSAGING_SERVICE_SID: SERVICE, HONE_SMS_STUDIO_ALLOWLIST: S.studioId })).toEqual({ ok: true, source: "shared", account: { owner: "legacy" }, messagingServiceSid: SERVICE, senderE164: SHARED_FROM });
    expect(await resolveStudioSmsSender(admin, S.studioId, { TWILIO_MESSAGING_SERVICE_SID: SERVICE, HONE_SMS_STUDIO_ALLOWLIST: S.studioId })).toEqual({ ok: false, reason: "no_active_sender" });
  });
  it("HON-93 (12 Dec): with the allowlist unset no studio texts from the shared sender, even before 0423", async () => {
    expect(await resolveStudioSmsSender(admin, S.studioId, { TWILIO_FROM_NUMBER: SHARED_FROM })).toEqual({ ok: false, reason: "no_active_sender" });
  });
  it("a SET allowlist still limits it, and a malformed one refuses (not applied never widens a set list)", async () => {
    expect(await resolveStudioSmsSender(admin, S.studioId, { TWILIO_FROM_NUMBER: SHARED_FROM, HONE_SMS_STUDIO_ALLOWLIST: T.studioId })).toEqual({ ok: false, reason: "no_active_sender" });
    expect(await resolveStudioSmsSender(admin, S.studioId, { TWILIO_FROM_NUMBER: SHARED_FROM, HONE_SMS_STUDIO_ALLOWLIST: "*" })).toEqual({ ok: false, reason: "no_active_sender" });
  });
});

describe.runIf(!pauseApplied)("before 0427 is applied (#1997): no studio is paused and no legacy sender is named, the state production has today", () => {
  it("the pause and legacy-sender reads answer from the real missing-function errors", async () => {
    expect(await readStudioSmsPauseState(admin, S.studioId)).toBe("not_paused");
    expect(await readLegacyStopSender(admin)).toEqual({ ok: true, sender: null });
  });
});

describe.runIf(!purgeApplied)("before 0429 is applied (#2012): the purge command reads as not applied from the real zero-argument answer", () => {
  it("so the daily purge cron skips with 200 instead of failing", async () => {
    expect(await rpcAcrossStackSignatures(admin, "purge_expired_studio_sms_test_verifications", [undefined])).toMatchObject({ ok: false, notApplied: true, code: "PGRST202" });
  });
});

describe.runIf(applied && !senderApplied)("0409/0410 applied, 0423 not yet (the middle of the apply): hashed calls step down to #1941's arguments", () => {
  it("with keys set, the permission read and a STOP still work through 0410's own signature", async () => {
    expect(process.env.SMS_PHONE_HASH_KEYS).toBeTruthy();
    expect(await readSmsPermissionFacts(admin, null, "+16475550125")).toMatchObject({ ok: true });
    expect(await recordSmsKeyword(admin, { sender: SHARED_FROM, phone: "+16475550125", kind: "stop", messageSid: `SM${randomUUID().replace(/-/g, "")}` })).toBe("recorded");
  });
});

describe.runIf(applied)("after 0409/0410 are applied: #1941's argument set still resolves, so 'not applied' cannot be read on a live chain", () => {
  it("no stack call answers a missing-object error", async () => {
    const facts = await readSmsPermissionFacts(admin, null, "+16475550123");
    expect(facts.ok).toBe(true);
    expect(await recordSmsKeyword(admin, { sender: "+16045550100", phone: "+16475550124", kind: "start", messageSid: `SM${randomUUID().replace(/-/g, "")}` })).not.toMatch(/not_applied|error/);
    for (const table of SMS_STACK_TABLES) {
      const { error } = await admin.from(table).select("*").limit(1);
      expect(classifySmsStackError(error, table), table).not.toBe("absent");
    }
  });
});

// CI runs the full chain, so the runIf(!applied) blocks above skip there. The blocks below run on EVERY chain (CI included):
// 1. the real PostgREST's answer for a missing function, which the classifier reads, is the shape rpcOver emits; 2. each not-applied
// state is built inside a rolled-back transaction, and the application's own calls (through rpcOver) answer as on main's chain.
const probe = async (fn: string, args: Record<string, unknown>) => (await admin.rpc(fn, args)).error as { code: string; message: string; hint: string | null };
// The real answer for a name that is not in the chain, re-keyed to the stack function it stands for: PostgREST builds the message from the
// called name and the sorted argument names alone, and a fuzzy hint names another function without an argument list.
const rekey = (e: { code: string; message: string; hint: string | null }, from: string, to: string) => ({
  ...e, message: e.message.replace(`public.${from}(`, `public.${to}(`).replace(`public.${from} without parameters`, `public.${to} without parameters`), hint: e.hint,
});
async function drop0409And0410(q: UserQuery) {
  await q(
    `do $$ declare f regprocedure; begin
       for f in select p.oid::regprocedure from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = any(array[
         'sms_send_permission_facts', 'record_sms_keyword', 'record_sms_consent', 'sms_stop_event_state', 'record_sms_provider_stop']) loop
         execute 'drop function ' || f;
       end loop; end $$`,
  );
}
// #1997's consent write steps down to 0409's form only for a booking, so the not-applied read is proved with that source.
const BOOKING = { source: "public_booking" as const };
const ARGS_1941: Record<string, Record<string, unknown>> = {
  sms_send_permission_facts: { p_studio_id: null, p_phone: "+16475550123" },
  record_sms_keyword: { p_sender: "+16045550100", p_phone: "+16475550123", p_kind: "stop", p_message_sid: "SMprobe" },
  record_sms_consent: { p_studio_id: null, p_client_id: null, p_agreed_phone: "+16475550123", p_purposes: [], p_wording_text: "x", p_wording_version: "x" },
};

describe("every chain (CI): a missing stack function reads the same through the real PostgREST and through rpcOver", () => {
  for (const [fn, args] of Object.entries(ARGS_1941)) {
    it(`${fn}: the real missing-function answer and rpcOver's both classify as absent, with the same code and message`, async () => {
      const name = `${fn}_absent_probe`;
      const real = await probe(name, args);
      expect(real.code).toBe("PGRST202");
      expect(real.hint === null || !real.hint.includes(`public.${name}(`)).toBe(true);
      expect(classifySmsStackError(rekey(real, name, fn), fn as never)).toBe("absent");
      await inRolledBackTx(async (q) => {
        const emulated = (await rpcOver(q).rpc(name, args)).error as { code: string; message: string; hint: string | null };
        expect({ code: emulated.code, message: emulated.message }).toEqual({ code: real.code, message: real.message });
        expect(classifySmsStackError(rekey(emulated, name, fn), fn as never)).toBe("absent");
      });
    });
  }
  it("an argument set that overlaps a real function's gets a hint naming it, from both, so it never reads as absent", async () => {
    const args = { ...ARGS_1941.sms_send_permission_facts, p_not_an_argument: 1 };
    const real = await probe("sms_send_permission_facts", args);
    expect(real.hint ?? "").toContain("public.sms_send_permission_facts(");
    expect(classifySmsStackError(real, "sms_send_permission_facts")).toBe("signature");
    await inRolledBackTx(async (q) => {
      const emulated = (await rpcOver(q).rpc("sms_send_permission_facts", args)).error as never;
      expect(classifySmsStackError(emulated, "sms_send_permission_facts")).toBe("signature");
    });
  });
});

describe("every chain (CI): before 0409/0410, built in a rolled-back transaction, the application reads not applied and keeps production's rule", () => {
  it("each stack function, called with #1941's own arguments, reads as not applied", async () => {
    await inRolledBackTx(async (q) => {
      await drop0409And0410(q);
      const db = rpcOver(q) as never;
      expect(await readSmsPermissionFacts(db, null, "+16475550123")).toEqual({ ok: false, notApplied: true });
      expect(await recordSmsKeyword(db, { sender: "+16045550100", phone: "+16475550123", kind: "stop", messageSid: "SMnotapplied" })).toBe("not_applied");
      expect(
        await recordSmsConsent(db, { studioId: S.studioId, clientId: randomUUID(), agreedPhone: "+16475550123", purposes: ["appointment_reminders"], wordingText: "x", wordingVersion: "x", ...BOOKING }),
      ).toMatchObject({ ok: false, notApplied: true });
    });
  });
  it("a consented client with no STOP may be texted; the client's own row STOP still refuses", async () => {
    await inRolledBackTx(async (q) => {
      await drop0409And0410(q);
      const db = rpcOver(q) as never;
      const base = { studioId: S.studioId, phone: "+16475550123", smsType: "reminder_24h" as const, rowConsentAt: new Date().toISOString(), rowStopAt: null };
      expect(await checkAppointmentSmsPermission(db, base)).toEqual({ ok: true, notApplied: true });
      expect(await checkAppointmentSmsPermission(db, { ...base, rowStopAt: new Date().toISOString() })).toEqual({ ok: false, reason: "stopped" });
    });
  });
});

async function dropFunctions(q: UserQuery, names: readonly string[]) {
  await q(
    `do $$ declare f regprocedure; begin
       for f in select p.oid::regprocedure from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = any(array[${names.map((n) => `'${n}'`).join(", ")}]) loop
         execute 'drop function ' || f;
       end loop; end $$`,
  );
}
const SENDER_AND_PAUSE = ["resolve_approved_studio_sms_sender", "studio_sms_pause_state", "sms_legacy_stop_sender", "studio_sms_shared_fallback_refused"] as const;

describe("every chain (CI): before 0423/0427, built in a rolled-back transaction, a studio keeps production's shared sender", () => {
  for (const fn of SENDER_AND_PAUSE) {
    it(`${fn}: the real missing-function answer and rpcOver's both classify as absent, with the same code and message`, async () => {
      const args = fn === "sms_legacy_stop_sender" ? {} : { p_studio_id: S.studioId };
      const name = `${fn}_absent_probe`;
      const real = await probe(name, args);
      expect(classifySmsStackError(rekey(real, name, fn), fn)).toBe("absent");
      await inRolledBackTx(async (q) => {
        const emulated = (await rpcOver(q).rpc(name, args)).error as { code: string; message: string; hint: string | null };
        expect({ code: emulated.code, message: emulated.message }).toEqual({ code: real.code, message: real.message });
      });
    });
  }
  it("the resolver reads as not applied and answers the shared sender for a listed studio, in both of production's forms; unset admits nobody", async () => {
    await inRolledBackTx(async (q) => {
      // 0663 calls the 0423 resolver internally. A real pre-0423 database
      // has neither. Keep the broken intermediate state a hard refusal too.
      await dropFunctions(q, SENDER_AND_PAUSE);
      expect(await resolveStudioSmsSender(rpcOver(q) as never, S.studioId, { TWILIO_FROM_NUMBER: SHARED_FROM }))
        .toEqual({ ok: false, reason: "read_failed" });
      await dropFunctions(q, ["shared_texting_state"]);
      const db = rpcOver(q) as never;
      expect(await resolveStudioSmsSender(db, S.studioId, { TWILIO_FROM_NUMBER: SHARED_FROM, HONE_SMS_STUDIO_ALLOWLIST: S.studioId })).toEqual({ ok: true, source: "shared", account: { owner: "legacy" }, messagingServiceSid: null, senderE164: SHARED_FROM });
      expect(await resolveStudioSmsSender(db, S.studioId, { TWILIO_FROM_NUMBER: SHARED_FROM, TWILIO_MESSAGING_SERVICE_SID: SERVICE, HONE_SMS_STUDIO_ALLOWLIST: S.studioId })).toEqual({ ok: true, source: "shared", account: { owner: "legacy" }, messagingServiceSid: SERVICE, senderE164: SHARED_FROM });
      expect(await resolveStudioSmsSender(db, S.studioId, { TWILIO_MESSAGING_SERVICE_SID: SERVICE, HONE_SMS_STUDIO_ALLOWLIST: S.studioId })).toEqual({ ok: false, reason: "no_active_sender" });
      expect(await resolveStudioSmsSender(db, S.studioId, { TWILIO_FROM_NUMBER: SHARED_FROM })).toEqual({ ok: false, reason: "no_active_sender" });
    });
  });
  it("a SET allowlist still limits it, and a malformed one refuses (not applied never widens a set list)", async () => {
    await inRolledBackTx(async (q) => {
      // 0663 calls the 0423 resolver internally. A real pre-0423 database
      // has neither. Keep the broken intermediate state a hard refusal too.
      await dropFunctions(q, SENDER_AND_PAUSE);
      expect(await resolveStudioSmsSender(rpcOver(q) as never, S.studioId, { TWILIO_FROM_NUMBER: SHARED_FROM }))
        .toEqual({ ok: false, reason: "read_failed" });
      await dropFunctions(q, ["shared_texting_state"]);
      const db = rpcOver(q) as never;
      expect(await resolveStudioSmsSender(db, S.studioId, { TWILIO_FROM_NUMBER: SHARED_FROM, HONE_SMS_STUDIO_ALLOWLIST: T.studioId })).toEqual({ ok: false, reason: "no_active_sender" });
      expect(await resolveStudioSmsSender(db, S.studioId, { TWILIO_FROM_NUMBER: SHARED_FROM, HONE_SMS_STUDIO_ALLOWLIST: "*" })).toEqual({ ok: false, reason: "no_active_sender" });
    });
  });
  it("before 0427: no studio is paused and no legacy sender is named, the state production has today", async () => {
    await inRolledBackTx(async (q) => {
      await dropFunctions(q, ["studio_sms_pause_state", "sms_legacy_stop_sender", "studio_sms_shared_fallback_refused"]);
      const db = rpcOver(q) as never;
      expect(await readStudioSmsPauseState(db, S.studioId)).toBe("not_paused");
      expect(await readLegacyStopSender(db)).toEqual({ ok: true, sender: null });
    });
  });
});

describe("every chain (CI): before 0429, built in a rolled-back transaction, the purge command reads as not applied", () => {
  it("the real zero-argument miss and rpcOver's match, and the daily purge cron skips with 200 instead of failing", async () => {
    const name = "purge_expired_studio_sms_test_verifications_absent_probe";
    const real = await probe(name, {});
    expect(classifySmsStackError(rekey(real, name, "purge_expired_studio_sms_test_verifications"), "purge_expired_studio_sms_test_verifications")).toBe("absent");
    await inRolledBackTx(async (q) => {
      const emulated = (await rpcOver(q).rpc(name, {})).error as { code: string; message: string };
      expect({ code: emulated.code, message: emulated.message }).toEqual({ code: real.code, message: real.message });
      await dropFunctions(q, ["purge_expired_studio_sms_test_verifications"]);
      expect(await rpcAcrossStackSignatures(rpcOver(q), "purge_expired_studio_sms_test_verifications", [undefined])).toMatchObject({ ok: false, notApplied: true, code: "PGRST202" });
    });
  });
});

describe("every chain (CI): before 0428, the two choice readers' real missing-function answers match rpcOver's", () => {
  const READERS = {
    waitlist_sms_reconsent_entry: { p_studio_id: null, p_entry_id: null, p_invitation_id: null },
    waitlist_sms_reconsent_state: { p_studio_id: null, p_entry_id: null, p_nonce_hash: null },
  } as const;
  for (const [fn, args] of Object.entries(READERS)) {
    it(`${fn}: both classify as absent, with the same code and message; the app's own argument set resolves on this chain`, async () => {
      const name = `${fn}_absent_probe`;
      const real = await probe(name, args);
      expect(classifySmsStackError(rekey(real, name, fn), fn as never)).toBe("absent");
      await inRolledBackTx(async (q) => {
        const emulated = (await rpcOver(q).rpc(name, args)).error as { code: string; message: string };
        expect({ code: emulated.code, message: emulated.message }).toEqual({ code: real.code, message: real.message });
      });
      expect((await admin.rpc(fn, args)).error).toBeNull();
    });
  }
});
