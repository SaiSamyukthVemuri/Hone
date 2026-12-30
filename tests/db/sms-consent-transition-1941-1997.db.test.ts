import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readClientTextConsentState } from "@/lib/sms/client-consent-state";
import { checkAppointmentSmsPermission, readSmsPermissionFacts } from "@/lib/sms/consent-ledger-store";
import { adminTx, closePool, seedStudio, type SeededStudio, type UserQuery } from "./helpers/harness";

const DIR = "supabase/migrations";
const fnSql = (file: string, name: string, after = 0) => {
  const text = readFileSync(`${DIR}/${file}`, "utf8");
  const start = text.indexOf(`create or replace function public.${name}(`, after);
  return text.slice(start, text.indexOf("\n$$;", start) + "\n$$;".length);
};
const WRITER_0409 = fnSql("0409_sms_consent_ledger.sql", "record_sms_consent");
const FACTS_0423 = fnSql("0423_studio_sms_sender_for_send.sql", "sms_send_permission_facts");
const UP_0426 = readFileSync(`${DIR}/0426_sms_consent_renewal.sql`, "utf8").replace(/^begin;$/m, "").replace(/^commit;\s*$/m, "");
const V2 = "appointment_sms_consent_v2";
const V2_TEXT = "Text me appointment confirmations and reminders from Hone on behalf of the studio.";
const SENDER = "+16045550100";

let S: SeededStudio;
beforeAll(async () => {
  S = await seedStudio("sms-transition-1941-1997");
});
afterAll(async () => {
  await closePool();
});

async function bookedClient(q: UserQuery): Promise<{ id: string; e164: string; consentAt: string }> {
  const tail = String(Math.floor(Math.random() * 1e7)).padStart(7, "0");
  const area = String(200 + Math.floor(Math.random() * 700));
  const id = randomUUID();
  const consentAt = "2026-12-12T10:00:00.000Z";
  await q(
    `insert into public.clients (id, studio_id, name, phone, sms_consent_at, sms_consent_source)
     values ($1, $2, 'Transition client', $3, $4::timestamptz, 'public_booking')`,
    [id, S.studioId, `(${area}) ${tail.slice(0, 3)}-${tail.slice(3)}`, consentAt],
  );
  return { id, e164: `+1${area}${tail}`, consentAt };
}
const book1941 = (q: UserQuery, c: { id: string; e164: string }) =>
  q(
    `select public.record_sms_consent(p_studio_id => $1, p_client_id => $2, p_agreed_phone => $3,
       p_purposes => '{appointment_confirmations,appointment_reminders}'::public.sms_consent_purpose[],
       p_wording_text => $4, p_wording_version => $5) as n`,
    [S.studioId, c.id, c.e164, V2_TEXT, V2],
  ).then((r) => Number(r.rows[0]!.n));
const adminOver = (q: UserQuery) => ({
  rpc: async (fn: string, args: Record<string, unknown>) => {
    const keys = Object.keys(args);
    const json = (v: unknown) => v !== null && typeof v === "object" && !(Array.isArray(v) && v.every((x) => typeof x === "string"));
    const sql = `select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}${json(args[k]) ? "::jsonb" : ""}`).join(", ")}) as f`;
    const r = await q(sql, keys.map((k) => (json(args[k]) ? JSON.stringify(args[k]) : args[k])));
    return { data: r.rows[0]!.f, error: null };
  },
});
async function expectSendableWithNoPrompt(q: UserQuery, c: { id: string; e164: string; consentAt: string }) {
  const admin = adminOver(q) as never;
  const rows = (await q(`select source, wording_version from public.sms_consent_events where client_id = $1 order by purpose`, [c.id])).rows;
  expect(rows).toEqual([
    { source: "public_booking", wording_version: V2 },
    { source: "public_booking", wording_version: V2 },
  ]);
  for (const smsType of ["confirmation", "reminder_24h"] as const) {
    expect(await checkAppointmentSmsPermission(admin, { studioId: S.studioId, clientId: c.id, phone: c.e164, smsType, sender: SENDER, rowConsentAt: c.consentAt }), smsType).toEqual({ ok: true });
  }
  const sender = (async () => ({ ok: true, messagingServiceSid: "MG1", senderE164: SENDER })) as never;
  const state = await readClientTextConsentState(admin, S.studioId, { id: c.id, phone: c.e164, sms_consent_at: c.consentAt }, { sender, facts: readSmsPermissionFacts });
  expect(state, "no renewal prompt on the chart").toBeNull();
}
const inRolledBackTx = async (fn: (q: UserQuery) => Promise<void>) => {
  const rollback = new Error("rollback");
  await expect(
    adminTx(async (q) => {
      await fn(q);
      throw rollback;
    }),
  ).rejects.toBe(rollback);
};

describe("a client who books on #1941's form keeps valid consent across #1997, in every order", () => {
  it("books under 0409's writer, then 0426 applies: sendable, no renewal prompt", async () => {
    await inRolledBackTx(async (q) => {
      await q(WRITER_0409);
      await q(FACTS_0423);
      const c = await bookedClient(q);
      expect(await book1941(q, c)).toBe(2);
      await q(UP_0426);
      await expectSendableWithNoPrompt(q, c);
    });
  });
  it("0426 is applied before #1997 deploys: #1941's 6-argument call still records the consent, and it is sendable", async () => {
    await inRolledBackTx(async (q) => {
      const c = await bookedClient(q);
      expect(await book1941(q, c)).toBe(2);
      await expectSendableWithNoPrompt(q, c);
    });
  });
  it("#1997 deploys before 0426 applies (0423's reader, no last_version): sendable, no renewal prompt", async () => {
    await inRolledBackTx(async (q) => {
      await q(WRITER_0409);
      await q(FACTS_0423);
      const c = await bookedClient(q);
      expect(await book1941(q, c)).toBe(2);
      await expectSendableWithNoPrompt(q, c);
    });
  });
});
