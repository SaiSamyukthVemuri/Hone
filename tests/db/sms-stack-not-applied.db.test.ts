import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { E2E_SERVICE_ROLE_KEY, E2E_SUPABASE_URL } from "@/e2e/helpers/local-env";
import { checkAppointmentSmsPermission, readSmsPermissionFacts, recordSmsConsent, recordSmsKeyword } from "@/lib/sms/consent-ledger-store";
import { lookupPhoneWideSuppression } from "@/lib/sms/phone-suppression-lookup";
import { SMS_STACK_TABLES, classifySmsStackError } from "@/lib/sms/stack-objects";
import { adminQuery, closePool, seedStudio, type SeededStudio, type UserQuery } from "./helpers/harness";
import { inRolledBackTx, rpcOver } from "./helpers/deploy-first";

const admin = createClient(E2E_SUPABASE_URL, E2E_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const applied = Boolean((await adminQuery("select to_regproc('public.sms_send_permission_facts') is not null as applied")).rows[0]?.applied);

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
    expect(await recordSmsConsent(admin, { studioId: randomUUID(), clientId: randomUUID(), agreedPhone: "+16475550123", purposes: ["appointment_reminders"], wordingText: "x", wordingVersion: "x" })).toMatchObject({ ok: false, notApplied: true });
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
