import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseSmsPermissionFacts, smsSendVerdict } from "@/lib/sms/consent-ledger";
import { adminTx, closePool, seedStudio, type SeededStudio, type UserQuery } from "./helpers/harness";

const MIGRATION = readFileSync("supabase/migrations/0409_sms_consent_ledger.sql", "utf8");
const DOWN = readFileSync("supabase/rollbacks/0409_sms_consent_ledger.down.sql", "utf8");
const VERSION = "appointment_sms_consent_v2";
const CONSENTED_AT = "2026-11-03T14:15:16.123456Z";

let S: SeededStudio;
let T: SeededStudio;
beforeAll(async () => {
  S = await seedStudio("sms-carry-s");
  T = await seedStudio("sms-carry-t");
});
afterAll(async () => {
  await closePool();
});

function phone() {
  const tail = String(Math.floor(Math.random() * 1e7)).padStart(7, "0");
  const area = String(200 + Math.floor(Math.random() * 700));
  return { display: `(${area}) ${tail.slice(0, 3)}-${tail.slice(3)}`, e164: `+1${area}${tail}` };
}

type Row = { phone?: string; consentSource?: string | null; consentAt?: string | null; optOut?: "twilio_stop" | "practitioner" };
async function seedClient(q: UserQuery, studio: SeededStudio, row: Row = {}): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into public.clients (id, studio_id, name, phone, sms_consent_at, sms_consent_source, sms_opted_out_at, sms_opt_out_source)
     values ($1, $2, 'Carry client', $3, $4::timestamptz, $5::text, case when $6::text is not null then now() end, $6::text)`,
    [id, studio.studioId, row.phone ?? phone().display, row.consentAt === undefined ? CONSENTED_AT : row.consentAt,
     row.consentSource === undefined ? "public_booking" : row.consentSource, row.optOut ?? null],
  );
  return id;
}
async function seedStoppedEntry(q: UserQuery, studio: SeededStudio, display: string): Promise<void> {
  await q(
    `insert into public.new_client_waitlist_entries (id, studio_id, name, email, phone, status, sms_opted_out_at, sms_opt_out_source)
     values ($1, $2, 'Prospect', $3, $4, 'waiting', now(), 'twilio_stop')`,
    [randomUUID(), studio.studioId, `carry-${randomUUID()}@example.test`, display],
  );
}
async function legacyRows(q: UserQuery, clientId: string) {
  return (
    await q(
      `select studio_id, phone_e164, purpose::text, source, wording_version, created_at, phone_verified_at
         from public.sms_consent_events where client_id = $1 order by purpose`,
      [clientId],
    )
  ).rows;
}

describe("consent must be proven for this client, studio, number and purpose", () => {
  it("preserves evidence but never authorizes a row-only, shared or restored number", async () => {
    const rollback = new Error("rollback");
    await expect(
      adminTx(async (q) => {
        const valid = phone();
        const included = await seedClient(q, S, { phone: valid.display });
        const excluded = {
          rowTwilioStop: await seedClient(q, S, { optOut: "twilio_stop" }),
          rowWithdrawal: await seedClient(q, S, { optOut: "practitioner" }),
          practitionerSource: await seedClient(q, S, { consentSource: "practitioner" }),
          importSource: await seedClient(q, S, { consentSource: "import" }),
          noConsent: await seedClient(q, S, { consentAt: null, consentSource: null }),
          unsendablePhone: await seedClient(q, S, { phone: "12" }),
          stopOnSamePhoneAtAnotherStudio: await (async () => {
            const shared = phone();
            await seedClient(q, T, { phone: shared.display, optOut: "twilio_stop" });
            return seedClient(q, S, { phone: shared.display });
          })(),
          withdrawalOnSamePhoneAtAnotherStudio: await (async () => {
            const shared = phone();
            await seedClient(q, T, { phone: shared.display, optOut: "practitioner" });
            return seedClient(q, S, { phone: shared.display });
          })(),
          waitlistStopOnSamePhone: await (async () => {
            const shared = phone();
            await seedStoppedEntry(q, T, shared.display);
            return seedClient(q, S, { phone: shared.display });
          })(),
        };

        const other = await seedClient(q, S, { phone: valid.display });
        const version = async (id: string, e164: string, studioId = S.studioId, purpose = "appointment_reminders") =>
          (await q("select public.sms_client_consent_version($1, $2, $3, $4) as v",
            [studioId, e164, purpose, id])).rows[0]!.v;
        const agree = async (id: string, e164: string) =>
          (await q(`select public.record_sms_consent($1, $2, $3,
            '{appointment_confirmations,appointment_reminders}'::public.sms_consent_purpose[],
            'Send confirmations and reminders', $4) as n`, [S.studioId, id, e164, VERSION])).rows[0]!.n;
        const allowed = async (e164: string, expected: boolean) => {
          const facts = parseSmsPermissionFacts((await q("select public.sms_send_permission_facts($1, $2) as f", [S.studioId, e164])).rows[0]!.f);
          expect(facts).not.toBeNull();
          for (const purpose of ["appointment_confirmations", "appointment_reminders"] as const) {
            expect(smsSendVerdict(facts!, { purpose, sender: "+16045550100" }).ok, purpose).toBe(expected);
          }
        };
        expect(await legacyRows(q, included)).toEqual([]);
        expect(await version(included, valid.e164)).toBe("");
        await allowed(valid.e164, false);
        for (const [name, id] of Object.entries(excluded)) expect(await legacyRows(q, id), name).toEqual([]);

        const next = phone();
        expect(await agree(included, next.e164)).toBe(0);
        expect(await agree(included, valid.e164)).toBe(2);
        await allowed(valid.e164, true);
        expect(await version(included, valid.e164)).toBe(VERSION);
        expect(await version(included, valid.e164, S.studioId, "appointment_confirmations")).toBe(VERSION);
        expect(await version(other, valid.e164)).toBe("");
        expect(await version(included, valid.e164, T.studioId)).toBe("");
        expect((await q("select public.sms_send_permission_facts($1, $2) as f", [T.studioId, valid.e164])).rows[0]!.f)
          .toMatchObject({ purposes: [] });
        const appointment = async (clientId: string, hour: number) => {
          const start = new Date(Date.now() + hour * 3_600_000).toISOString();
          return (await q(`insert into public.appointments
            (studio_id, client_id, practitioner_id, service_id, starts_at, ends_at, duration_minutes,
             buffer_minutes_snapshot, blocked_ends_at, status)
            values ($1, $2, $3, null, $4, $4::timestamptz + interval '30 minutes', 30, 0,
                    $4::timestamptz + interval '30 minutes', 'confirmed') returning id`,
            [S.studioId, clientId, S.practitionerId, start])).rows[0]!.id as string;
        };
        const viaVisit = async (appointmentId: string | null, studio = S.studioId, clientId: string | null = null) =>
          (await q("select public.sms_client_consent_version($1, $2, 'appointment_reminders', $3, $4) as v",
            [studio, valid.e164, clientId, appointmentId])).rows[0]!.v;
        const mine = await appointment(included, 36);
        const theirs = await appointment(other, 38);
        expect(await viaVisit(mine)).toBe(VERSION);
        expect(await viaVisit(theirs)).toBe("");
        expect(await viaVisit(mine, T.studioId)).toBe("");
        expect(await viaVisit(theirs, S.studioId, included)).toBe("");
        expect(await viaVisit(mine, S.studioId, included)).toBe("");
        expect(await viaVisit(null)).toBe("");
        // Only exercise the pre-drop guard, in this synthetic transaction. Keep every object intact.
        const guard = DOWN.match(/do \$\$[\s\S]*?\n  end if;/)?.[0];
        expect(guard).toContain("preserve existing consent evidence");
        expect(guard).not.toMatch(/\bdrop\b/i);
        await q("savepoint refuse_down");
        await expect(q(guard + "\nend $$;")).rejects.toMatchObject({ code: "23514" });
        await q("rollback to savepoint refuse_down");
        expect(await viaVisit(mine)).toBe(VERSION);
        const evidence = await legacyRows(q, included);
        expect(evidence.map((r) => r.purpose)).toEqual(["appointment_confirmations", "appointment_reminders"]);
        for (const r of evidence) expect(r).toMatchObject({
          studio_id: S.studioId, phone_e164: valid.e164, source: "public_booking", wording_version: VERSION, phone_verified_at: null,
        });

        const change = (value: string | null) => q("update public.clients set phone = $2 where id = $1", [included, value]);
        await change(valid.e164);
        expect(await version(included, valid.e164)).toBe(VERSION);
        await change(next.display);
        expect(await viaVisit(mine)).toBe("");
        expect(await version(included, valid.e164)).toBe("");
        expect(await version(included, next.e164)).toBe("");
        await change(valid.display);
        await allowed(valid.e164, false);
        expect(await version(included, valid.e164)).toBe("");
        expect(await legacyRows(q, included)).toEqual(evidence);
        expect(await agree(other, valid.e164)).toBe(2);
        expect(await viaVisit(theirs)).toBe(VERSION);
        expect(await viaVisit(mine)).toBe("");
        expect(await version(other, valid.e164)).toBe(VERSION);
        expect(await version(included, valid.e164)).toBe("");
        expect(await agree(included, valid.e164)).toBe(2);
        expect(await version(included, valid.e164)).toBe(VERSION);
        await change(null);
        await change(valid.display);
        expect(await version(included, valid.e164)).toBe("");
        expect(await version(other, valid.e164)).toBe(VERSION);
        expect((await legacyRows(q, included)).length).toBe(4);
        await allowed(valid.e164, true);
        await seedClient(q, T, { phone: valid.display, optOut: "practitioner" });
        await allowed(valid.e164, false);
        expect(await version(other, valid.e164)).toBe(VERSION);
        const micro = await q("select sms_consent_at = $2::timestamptz as exact from public.clients where id = $1", [included, CONSENTED_AT]);
        expect(micro.rows[0]!.exact).toBe(true);
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });
  it("0409 contains only the explicit writer and no copy of row or import stamps", () => {
    expect(MIGRATION.match(/insert into public\.sms_consent_events\s*\(/gi)).toHaveLength(1);
    expect(MIGRATION).toContain("v_phone, p.purpose, 'public_booking', p_wording_text, p_wording_version");
    expect(MIGRATION).not.toContain("legacy_client_row_v1");
  });
});
