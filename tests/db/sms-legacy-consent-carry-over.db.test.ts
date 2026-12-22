import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseSmsPermissionFacts, smsSendVerdict } from "@/lib/sms/consent-ledger";
import { adminTx, closePool, seedStudio, type SeededStudio, type UserQuery } from "./helpers/harness";

// owner decision, 11 Dec 2026, option A. "Valid recorded consent" (0409 header, item 4) is exactly a clients row with sms_consent_at set,
// sms_consent_source 'public_booking', no opt-out on the row, a sendable phone, and no opted-out client row or waitlist entry for the
// same phone at any studio. Each one carries over as one legacy ledger row per purpose, with no expiry. This runs 0409's own statement.
const MIGRATION = readFileSync("supabase/migrations/0409_sms_consent_ledger.sql", "utf8");
const CARRY_OVER = MIGRATION.slice(
  MIGRATION.indexOf("insert into public.sms_consent_events (studio_id, client_id, phone_e164, purpose, source, wording_text, wording_version, created_at)"),
  MIGRATION.indexOf(" order by c.id, p.purpose;") + " order by c.id, p.purpose;".length,
);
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

describe("existing valid recorded consent carries over (option A); nothing else does", () => {
  it("each case, then a re-run that adds nothing, all in one rolled-back transaction", async () => {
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

        await q(CARRY_OVER);

        const rows = await legacyRows(q, included);
        expect(rows.map((r) => r.purpose)).toEqual(["appointment_confirmations", "appointment_reminders"]);
        for (const r of rows) {
          expect(r).toMatchObject({ studio_id: S.studioId, phone_e164: valid.e164, source: "legacy_client_row", wording_version: "legacy_client_row_v1", phone_verified_at: null });
          expect(new Date(r.created_at as string).toISOString()).toBe("2026-11-03T14:15:16.123Z");
        }
        const micro = await q(`select bool_and(created_at = $2::timestamptz) as exact from public.sms_consent_events where client_id = $1`, [included, CONSENTED_AT]);
        expect(micro.rows[0]!.exact).toBe(true);
        for (const [name, id] of Object.entries(excluded)) {
          expect(await legacyRows(q, id), name).toEqual([]);
        }

        const before = (await q(`select count(*)::int n from public.sms_consent_events`)).rows[0]!.n;
        await q(CARRY_OVER);
        expect((await q(`select count(*)::int n from public.sms_consent_events`)).rows[0]!.n).toBe(before);

        const facts = parseSmsPermissionFacts((await q(`select public.sms_send_permission_facts($1, $2) as f`, [S.studioId, valid.e164])).rows[0]!.f);
        expect(facts).not.toBeNull();
        for (const purpose of ["appointment_confirmations", "appointment_reminders"] as const) {
          expect(smsSendVerdict(facts!, { purpose, sender: "+16045550100" }), purpose).toEqual({ ok: true });
        }
        const otherStudio = parseSmsPermissionFacts((await q(`select public.sms_send_permission_facts($1, $2) as f`, [T.studioId, valid.e164])).rows[0]!.f);
        expect(otherStudio!.purposes).toEqual([]);
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });
  it("the statement under test is the migration's own, and it never calls now()", () => {
    expect(CARRY_OVER.startsWith("insert into public.sms_consent_events")).toBe(true);
    expect(CARRY_OVER).toContain("'legacy_client_row'");
    expect(CARRY_OVER).not.toMatch(/now\(\)/i);
  });
});
