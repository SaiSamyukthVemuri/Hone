import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { E2E_SERVICE_ROLE_KEY, E2E_SUPABASE_URL } from "@/e2e/helpers/local-env";
import { randomNanpTestNumber } from "@/e2e/helpers/nanp-test-number";
import { smsSendVerdict } from "@/lib/sms/consent-ledger";
import { checkAppointmentSmsPermission, noteProviderOptOut, readSmsPermissionFacts, readStopEventState, recordSmsConsent, recordSmsKeyword } from "@/lib/sms/consent-ledger-store";
// @ts-expect-error -- a plain .mjs operator script with no type declarations
import { runAttribution } from "../../scripts/sms-platform-number.mjs";
import { adminQuery, adminTx, closePool, seedStudio, type SeededStudio, type UserQuery } from "./helpers/harness";

// The rule before the shared number's set day, on the real ledger and the real send check.
const admin = createClient(E2E_SUPABASE_URL, E2E_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const SHARED = "+16045550164";
const OWN = "+18885550165";
const OTHER = "+18885550166";
let studio: SeededStudio;
beforeAll(async () => {
  studio = await seedStudio("shared-number-hold");
});
afterAll(async () => {
  // A STOP without a number left behind would refuse every later approval of a studio's own number on this stack.
  await adminQuery("begin; set local session_replication_role = replica; delete from public.sms_keyword_events where source = 'legacy_row_opt_out' and occurred_at = '2026-06-01T15:00:00.123Z'; commit");
  await closePool();
});
beforeEach(() => {
  // As in production, where no hash key is set. A hashed row left behind would also refuse every later suite's plain write.
  vi.stubEnv("SMS_PHONE_HASH_KEYS", "");
  vi.stubEnv("SMS_PHONE_HASH_ACTIVE_KEY", "");
  vi.stubEnv("TWILIO_FROM_NUMBER", SHARED);
  vi.stubEnv("HONE_SMS_SHARED_NUMBER_HOLD_UNTIL", "");
});
afterEach(() => vi.unstubAllEnvs());

const sid = () => `SM${randomUUID().replace(/-/g, "")}`;
const send = (to: string, phone: string, kind: "stop" | "start", messageSid = sid()) => recordSmsKeyword(admin, { sender: to, phone, kind, messageSid });
async function agreedPhone() {
  const phone = randomNanpTestNumber("604");
  const id = randomUUID();
  await adminQuery(`insert into public.clients (id, studio_id, name, phone) values ($1, $2, 'Hold client', $3)`, [id, studio.studioId, phone]);
  const agreed = await recordSmsConsent(admin, {
    studioId: studio.studioId, clientId: id, agreedPhone: phone, purposes: ["appointment_reminders"], wordingText: "Text me reminders.",
    wordingVersion: "appointment_sms_consent_v2", source: "public_booking",
  });
  expect(agreed).toMatchObject({ ok: true });
  return phone;
}
async function textsFrom(phone: string) {
  const read = await readSmsPermissionFacts(admin, studio.studioId, phone);
  if (!read.ok) throw new Error("the send check gave no answer");
  return Object.fromEntries([["shared", SHARED], ["own", OWN], ["other", OTHER]].map(([name, sender]) =>
    [name, smsSendVerdict(read.facts, { purpose: "appointment_reminders", sender: sender! }).ok]));
}

const OLD = "2026-06-01T15:00:00.123Z";
// The old application left only the stamp; 0410 wrote the STOP without a number beside it.
async function oldStop(phone: string, backfilled: boolean) {
  await adminQuery("update public.clients set sms_opted_out_at = $2, sms_opt_out_source = 'twilio_stop' where phone = $1", [phone, OLD]);
  if (backfilled) await adminQuery("insert into public.sms_keyword_events (sender_e164, phone_e164, kind, source, occurred_at) values (null, $1, 'stop', 'legacy_row_opt_out', $2)", [phone, OLD]);
}
// As the inbound route does: the ledger first, then a stamp at the STOP's own time on every row without one.
async function stop(phone: string, to = SHARED) {
  const id = sid();
  expect(await send(to, phone, "stop", id)).toBe("recorded");
  const event = await readStopEventState(admin, id, phone);
  if (!event.ok || !event.state) throw new Error("the STOP was not found");
  await adminQuery("update public.clients set sms_opted_out_at = $2, sms_opt_out_source = 'twilio_stop' where phone = $1 and sms_opted_out_at is null", [phone, new Date(event.state.occurredAt).toISOString()]);
}
async function mayText(phone: string, studioId = studio.studioId, sender = SHARED) {
  const [row] = (await adminQuery("select id, sms_opted_out_at from public.clients where phone = $1 and studio_id = $2", [phone, studioId])).rows;
  const rowStopAt = row!.sms_opted_out_at ? new Date(row!.sms_opted_out_at as string).toISOString() : null;
  const verdict = await checkAppointmentSmsPermission(admin, { studioId, clientId: row!.id as string, phone, smsType: "reminder_24h", sender, rowStopAt, rowConsentAt: null });
  return verdict.ok ? "yes" : verdict.reason;
}
const withoutConsent = (phone: string, studioId: string) =>
  adminQuery("insert into public.clients (id, studio_id, name, phone) values ($1, $2, 'No consent', $3)", [randomUUID(), studioId, phone]);

describe("on the shared number START lifts only a STOP recorded since this release (owner, 25 Dec 2026)", () => {
  it("a new STOP stops every number, and START to the shared one brings them back", async () => {
    const phone = await agreedPhone();
    expect(await textsFrom(phone)).toEqual({ shared: true, own: true, other: true });
    await stop(phone);
    expect(await textsFrom(phone)).toEqual({ shared: false, own: false, other: false });
    expect(await mayText(phone)).toBe("stopped");
    expect(await send(OWN, phone, "start")).toBe("noop");
    expect(await mayText(phone)).toBe("stopped");
    expect(await send(SHARED, phone, "start")).toBe("restored");
    expect(await textsFrom(phone)).toEqual({ shared: true, own: true, other: true });
    expect(await mayText(phone)).toBe("yes");
  });
  it.each([["with its row from 0410", true], ["that came between the database step and the new application", false]])("an old STOP %s stays after START, also after a second STOP and START", async (_name, backfilled) => {
    const phone = await agreedPhone();
    await oldStop(phone, backfilled);
    expect(await send(SHARED, phone, "start")).toBe("noop");
    expect(await mayText(phone)).toBe("stopped");
    await stop(phone);
    expect(await send(SHARED, phone, "start")).toBe("restored");
    expect(await mayText(phone)).toBe("stopped");
    await adminQuery("delete from public.clients where phone = $1", [phone]);
  });
  it("STOP twice, then one START: texts are back", async () => {
    const phone = await agreedPhone();
    await stop(phone);
    await stop(phone);
    expect(await send(SHARED, phone, "start")).toBe("restored");
    expect(await mayText(phone)).toBe("yes");
  });
  it("START without a STOP changes nothing, and no START gives anybody a consent", async () => {
    const phone = randomNanpTestNumber("604");
    await withoutConsent(phone, studio.studioId);
    expect(await send(SHARED, phone, "start")).toBe("noop");
    expect(await mayText(phone)).toBe("no_consent_for_purpose");
    await stop(phone);
    expect(await send(SHARED, phone, "start")).toBe("restored");
    expect(await mayText(phone)).toBe("no_consent_for_purpose");
  });
  it("two studios on the number: one STOP stops both, START brings back only the one the client agreed to", async () => {
    const other = await seedStudio("shared-number-second");
    const phone = await agreedPhone();
    await withoutConsent(phone, other.studioId);
    await stop(phone);
    expect([await mayText(phone), await mayText(phone, other.studioId)]).toEqual(["stopped", "stopped"]);
    expect(await send(SHARED, phone, "start")).toBe("restored");
    expect([await mayText(phone), await mayText(phone, other.studioId)]).toEqual(["yes", "no_consent_for_purpose"]);
  });
  it("a STOP to a studio's own number also stops the shared one, until START to that own number", async () => {
    const phone = await agreedPhone();
    const id = sid();
    expect(await send(OWN, phone, "stop", id)).toBe("recorded");
    expect(await textsFrom(phone)).toEqual({ shared: false, own: false, other: true });
    expect(await send(OWN, phone, "stop", id)).toBe("duplicate");
    expect(await send(SHARED, phone, "start")).toBe("noop");
    expect(await send(OWN, phone, "start")).toBe("restored");
    expect(await textsFrom(phone)).toEqual({ shared: true, own: true, other: true });
  });
  it("an opt-out only Twilio knows counts as old: no START lifts it", async () => {
    const phone = await agreedPhone();
    await noteProviderOptOut(admin, phone, { ok: false, providerErrorCode: 21610 }, SHARED);
    expect(await send(SHARED, phone, "start")).toBe("noop");
    expect(await mayText(phone)).toBe("stopped");
  });
});

describe("naming the shared number as the sender of the STOPs from before this release", () => {
  const ROLLBACK = new Error("rollback");
  // One savepoint stands in for the script's own transaction, so naming the number never outlives the case.
  const inside = (q: UserQuery) => ({
    query: (text: string, values?: unknown[]) =>
      q({ begin: "savepoint script", commit: "release savepoint script", rollback: "rollback to savepoint script" }[text] ?? text, values),
  });
  const legacyStop = (q: UserQuery, phone: string) =>
    q(`insert into public.sms_keyword_events (sender_e164, phone_e164, kind, source) values (null, $1, 'stop', 'legacy_row_opt_out')`, [phone]);
  const standing = async (q: UserQuery, phone: string) =>
    (await q(`select sender_e164 as sender, source from public.sms_keyword_events where phone_e164 = $1 order by seq`, [phone])).rows;
  it("keeps each one for every number, frees the approval of studio numbers, and a START still lifts nothing", async () => {
    await expect(adminTx(async (q) => {
      const [shared, first, second] = [1, 2, 3].map(() => randomNanpTestNumber("555"));
      await q(`select public.register_sms_platform_number($1, null, 'ops-handle')`, [shared]);
      for (const phone of [first, second]) await legacyStop(q, phone!);
      const out = await runAttribution(inside(q), { phone: shared, actor: "ops-handle" });
      expect(out).toEqual({ result: "attributed", rows: out.rows, kept: out.rows });
      expect(out.rows).toBeGreaterThanOrEqual(2);
      for (const phone of [first, second]) {
        expect(await standing(q, phone!)).toEqual([{ sender: shared, source: "legacy_row_opt_out" }, { sender: null, source: "twilio_inbound" }]);
        await q(`select public.record_sms_keyword($1, $2, 'start', $3)`, [shared, phone, sid()]);
        const facts = (await q(`select public.sms_send_permission_facts(null, $1, null) as f`, [phone])).rows[0]!.f as { keywords: Array<{ sender: string | null; stop_stands: boolean }> };
        expect(facts.keywords.find((k) => k.sender === null)).toMatchObject({ stop_stands: true });
      }
      const unnamed = await q(`select count(*)::int as n from public.sms_keyword_events where sender_e164 is null and source = 'legacy_row_opt_out'`);
      expect(unnamed.rows[0]!.n).toBe(0);
      expect(await runAttribution(inside(q), { phone: shared, actor: "ops-handle" })).toEqual({ result: "already_attributed", rows: 0, kept: 0 });
      throw ROLLBACK;
    })).rejects.toBe(ROLLBACK);
  });
  it("a number that is not on the list changes nothing", async () => {
    await expect(adminTx(async (q) => {
      const phone = randomNanpTestNumber("555");
      await legacyStop(q, phone);
      expect(await runAttribution(inside(q), { phone: randomNanpTestNumber("555"), actor: "ops-handle" })).toEqual({ result: "not_a_platform_number", rows: 0, kept: 0 });
      expect(await standing(q, phone)).toEqual([{ sender: null, source: "legacy_row_opt_out" }]);
      throw ROLLBACK;
    })).rejects.toBe(ROLLBACK);
  });
});
