import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { E2E_SERVICE_ROLE_KEY, E2E_SUPABASE_URL } from "@/e2e/helpers/local-env";
import { checkAppointmentSmsPermission, readSmsPermissionFacts, recordSmsConsent, recordSmsKeyword } from "@/lib/sms/consent-ledger-store";
import { lookupPhoneWideSuppression } from "@/lib/sms/phone-suppression-lookup";
import { SMS_STACK_TABLES, classifySmsStackError } from "@/lib/sms/stack-objects";
import { adminQuery, closePool, seedStudio, type SeededStudio } from "./helpers/harness";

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
