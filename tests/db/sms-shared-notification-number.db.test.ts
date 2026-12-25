import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
vi.unmock("@/lib/sms/studio-country");
import { E2E_SERVICE_ROLE_KEY, E2E_SUPABASE_URL } from "@/e2e/helpers/local-env";
import { randomNanpTestNumber } from "@/e2e/helpers/nanp-test-number";
import { parseSmsPermissionFacts, smsSendVerdict } from "@/lib/sms/consent-ledger";
import { APPOINTMENT_SMS_HELP_REPLY, appointmentSmsHelpReply } from "@/lib/sms/appointment-sms-copy";
import { resolveHelpReplyStudio } from "@/lib/sms/help-reply-studio";
import { readStudioSmsCountry } from "@/lib/sms/studio-country";
import { resolveStudioSmsSender } from "@/lib/sms/studio-sender";
import { adminQuery, closePool, seedStudio, type SeededStudio } from "./helpers/harness";

// HON-93 (12 Dec): the shared notification number serves listed studios whose verified payment jurisdiction is in its country list
// (default Canada). STOP and START on it are per number (0427), so they act for every studio that uses it.

const admin = createClient(E2E_SUPABASE_URL, E2E_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const SHARED_FROM = "+16045550163";
const OWN_NUMBER = "+16045550300";
const WORDING = "Text me appointment confirmations and reminders from Harness.\nMsg & data rates may apply.";
const VERSION = "appointment_sms_consent_v3";
const BOTH = "{appointment_confirmations,appointment_reminders}";

let CA1: SeededStudio;
let CA2: SeededStudio;
let US: SeededStudio;
let NONE: SeededStudio;
beforeAll(async () => {
  CA1 = await seedStudio("shared-num-ca1");
  CA2 = await seedStudio("shared-num-ca2");
  US = await seedStudio("shared-num-us", { verifiedPaymentJurisdiction: false });
  const us = await adminQuery(`select * from public.set_studio_payment_jurisdiction($1,'US','usd',$2,$3,false,$4)`, [
    US.studioId,
    "fixture:db-harness",
    "Synthetic verified onboarding pair",
    "fixture:shared-num-us",
  ]);
  expect(us.rows[0]?.out_result).toBe("initialized");
  NONE = await seedStudio("shared-num-none", { verifiedPaymentJurisdiction: false });
});
afterAll(async () => {
  await closePool();
});

const listed = () => ({ TWILIO_FROM_NUMBER: SHARED_FROM, HONE_SMS_STUDIO_ALLOWLIST: [CA1, CA2, US, NONE].map((s) => s.studioId).join(",") });
const SHARED = { ok: true, source: "shared", account: { owner: "legacy" }, messagingServiceSid: null, senderE164: SHARED_FROM };

describe("the studio's country is read from its verified payment jurisdiction", () => {
  it("CA, US, and missing", async () => {
    expect(await readStudioSmsCountry(admin, CA1.studioId)).toBe("CA");
    expect(await readStudioSmsCountry(admin, US.studioId)).toBe("US");
    expect(await readStudioSmsCountry(admin, NONE.studioId)).toBe("missing");
  });
});

describe("only listed studios in the configured countries use the shared number", () => {
  it("both listed Canadian studios resolve to the shared number; the listed US studio and the unverified one do not", async () => {
    expect(await resolveStudioSmsSender(admin, CA1.studioId, listed())).toEqual(SHARED);
    expect(await resolveStudioSmsSender(admin, CA2.studioId, listed())).toEqual(SHARED);
    expect(await resolveStudioSmsSender(admin, US.studioId, listed())).toEqual({ ok: false, reason: "no_active_sender" });
    expect(await resolveStudioSmsSender(admin, NONE.studioId, listed())).toEqual({ ok: false, reason: "no_active_sender" });
  });
  it("no country configuration admits the listed US studio", async () => {
    for (const countries of ["CA,US", "US"]) {
      expect(await resolveStudioSmsSender(admin, US.studioId, { ...listed(), HONE_SMS_SHARED_SENDER_COUNTRIES: countries })).toEqual({ ok: false, reason: "no_active_sender" });
    }
  });
  it("an unset allowlist admits nobody", async () => {
    expect(await resolveStudioSmsSender(admin, CA1.studioId, { TWILIO_FROM_NUMBER: SHARED_FROM })).toEqual({ ok: false, reason: "no_active_sender" });
  });
});

async function consentedClient(studio: SeededStudio, phone: string): Promise<void> {
  const id = randomUUID();
  const national = phone.slice(2);
  await adminQuery(`insert into public.clients (id, studio_id, name, phone) values ($1, $2, 'Shared-number client', $3)`, [
    id,
    studio.studioId,
    `(${national.slice(0, 3)}) ${national.slice(3, 6)}-${national.slice(6)}`,
  ]);
  const n = await adminQuery(`select public.record_sms_consent($1, $2, $3, $4::public.sms_consent_purpose[], $5, $6, 'public_booking') as n`, [
    studio.studioId,
    id,
    phone,
    BOTH,
    WORDING,
    VERSION,
  ]);
  expect(Number(n.rows[0]!.n)).toBe(2);
}
const keyword = (sender: string, phone: string, kind: "stop" | "start") =>
  adminQuery(`select public.record_sms_keyword($1, $2, $3, $4) as r`, [sender, phone, kind, `SM${randomUUID().replace(/-/g, "")}`]).then((r) =>
    String(r.rows[0]!.r),
  );
async function verdict(studio: SeededStudio, phone: string, sender: string) {
  const r = await adminQuery(`select public.sms_send_permission_facts($1, $2) as f`, [studio.studioId, phone]);
  const facts = parseSmsPermissionFacts(r.rows[0]!.f);
  expect(facts).not.toBeNull();
  return smsSendVerdict(facts!, { purpose: "appointment_reminders", sender });
}

describe("STOP and START on the shared number act for every studio that uses it (0427: per number)", () => {
  it("a STOP to the shared number blocks both Canadian studios' texts to that phone, and a START to it restores both", async () => {
    const phone = randomNanpTestNumber("604");
    await consentedClient(CA1, phone);
    await consentedClient(CA2, phone);
    expect((await verdict(CA1, phone, SHARED_FROM)).ok).toBe(true);
    expect((await verdict(CA2, phone, SHARED_FROM)).ok).toBe(true);
    expect(await keyword(SHARED_FROM, phone, "stop")).toBe("recorded");
    expect(await verdict(CA1, phone, SHARED_FROM)).toEqual({ ok: false, reason: "stopped" });
    expect(await verdict(CA2, phone, SHARED_FROM)).toEqual({ ok: false, reason: "stopped" });
    expect((await verdict(CA1, phone, OWN_NUMBER)).ok).toBe(true);
    expect(await keyword(SHARED_FROM, phone, "start")).toBe("restored");
    expect((await verdict(CA1, phone, SHARED_FROM)).ok).toBe(true);
    expect((await verdict(CA2, phone, SHARED_FROM)).ok).toBe(true);
  });
});

describe("HELP to the shared number names Hone support, never either studio", () => {
  it("the shared number belongs to no studio, so the reply is Hone's", async () => {
    const studio = await resolveHelpReplyStudio(admin, SHARED_FROM);
    expect(studio).toBeNull();
    const reply = studio ? appointmentSmsHelpReply(studio) : APPOINTMENT_SMS_HELP_REPLY;
    expect(reply).toContain("support@hone.care");
    expect(reply).not.toContain("Harness");
  });
});
