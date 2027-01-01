import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { APPOINTMENT_SMS_CONSENT_VERSION } from "@/lib/sms/appointment-sms-copy";
import { passesConsentGate } from "@/lib/sms/consent-gate";
import { ledgerPhoneArgs } from "@/lib/sms/phone-hash";
import { isPhoneSuppressedPhoneWide } from "@/lib/sms/suppression";
import { SMS_HASH_TEST_ENV } from "@/tests/stubs/sms-hash-test-env";
import { randomNanpTestNumber } from "../../e2e/helpers/nanp-test-number";
import { baseAppStop, inRolledBackTx } from "./helpers/deploy-first";
import { closePool, seedStudio, type SeededStudio, type UserQuery } from "./helpers/harness";

// Today's sender reads the client row and every opted-out row with the same phone. These cases take the texting release and
// then the eleven consent migrations back, ask the sender's own functions, put the eleven on again, ask, put the rest on, and ask once more.
// All of it is rolled back.
const RELEASE = ["0409", "0410", "0423", "0426", "0427", "0428", "0449", "0458", "0650", "0730", "0731"];
// The release after the eleven, in the order it is applied (docs/runbooks/sms-p0-activation.md, section 0).
const LATER = [
  "0429", "0463", "0464", "0476", "0513", "0576", "0660", "0661", "0662", "0663", "0664", "0720", "0721", "0722", "0723",
  "0732", "0733", "0734", "0735", "0736", "0507", "0737", "0738", "0740",
];
const fileOf = (dir: string, version: string) => {
  const name = readdirSync(dir).find((f) => f.startsWith(`${version}_`));
  if (!name) throw new Error(`no ${version} in ${dir}`);
  return readFileSync(`${dir}/${name}`, "utf8").replace(/^begin;$/m, "").replace(/^commit;$/m, "");
};

const NEW_TABLES = [
  "us_sms_pilot_events", "appointment_reminder_deliveries", "appointment_change_sms_events", "appointment_change_sms_choices",
  "appointment_change_sms_settings", "us_texting_number_orders", "us_texting_decisions", "studio_number_purchases",
  "studio_shared_texting_days", "studio_shared_texting_agreements", "studio_text_choices", "studio_texting_emails", "studio_texting_costs",
  "studio_texting_days", "studio_sms_shared_number_requests", "studio_sms_customer_profiles", "studio_sms_sender_test_verifications",
  "studio_sms_identities", "studio_sms_sender_owner_consents",
  "sms_consent_events", "sms_client_consent_bindings", "sms_keyword_events", "sms_inbound_receipts", "sms_stop_holds",
  "sms_keyword_backfill_runs", "studio_sms_pause_events", "sms_platform_numbers", "sms_legacy_stop_attribution",
  "sms_shared_stop_carries", "waitlist_sms_reconsent_attempts", "waitlist_sms_reconsent_events", "sms_destination_blocks",
  "sms_send_destinations", "studio_twilio_accounts", "sms_renewal_revisions",
];

async function takeBack(q: UserQuery) {
  await q("set constraints all immediate");
  await q("set local session_replication_role = replica");
  for (const t of NEW_TABLES) await q(`delete from public.${t}`);
  await q("update public.studio_sms_senders set account_owner = null, account_sid = null, account_country = null");
  await q("set local session_replication_role = origin");
  for (const v of [...RELEASE, ...LATER].reverse()) await q(fileOf("supabase/rollbacks", v));
  expect((await q("select to_regclass('public.sms_consent_events') as t")).rows[0]!.t).toBeNull();
}
async function putOn(q: UserQuery, versions: string[]) {
  await q("set constraints all immediate");
  for (const v of versions) await q(fileOf("supabase/migrations", v));
  expect((await q("select to_regclass('public.sms_renewal_revisions') as t")).rows[0]!.t).not.toBeNull();
}

let studio: SeededStudio;
beforeAll(async () => {
  studio = await seedStudio("sender-unchanged");
});
afterAll(closePool);

type Who = "agreeing" | "stopped" | "never agreed" | "shares a stopped number";
async function seedClients(q: UserQuery): Promise<Record<Who, { id: string; phone: string }>> {
  const add = async (phone: string, agreed: boolean, stopped: boolean) => {
    const id = randomUUID();
    await q(
      `insert into public.clients (id, studio_id, name, phone, email, sms_consent_at, sms_consent_source, sms_opted_out_at, sms_opt_out_source)
       values ($1, $2, 'Sender fixture', $3, $4, case when $5 then timestamptz '2026-11-01 10:00+00' end, case when $5 then 'public_booking' end,
               case when $6 then timestamptz '2026-11-02 10:00+00' end, case when $6 then 'twilio_stop' end)`,
      [id, studio.studioId, phone, `${id}@harness.local`, agreed, stopped],
    );
    return { id, phone };
  };
  const stoppedPhone = randomNanpTestNumber("555");
  return {
    agreeing: await add(randomNanpTestNumber("555"), true, false),
    stopped: await add(stoppedPhone, true, true),
    "never agreed": await add(randomNanpTestNumber("555"), false, false),
    "shares a stopped number": await add(stoppedPhone, true, false),
  };
}

async function decide(q: UserQuery, id: string): Promise<string> {
  const client = (await q("select phone, sms_consent_at, sms_opted_out_at from public.clients where id = $1", [id])).rows[0] as
    { phone: string; sms_consent_at: string | null; sms_opted_out_at: string | null };
  const gate = passesConsentGate({
    studio: { id: studio.studioId, send_confirmation_sms: true, send_24h_sms_reminders: true, send_2h_sms_reminders: true },
    client,
    smsType: "confirmation",
  });
  if (!gate.ok) return gate.reason;
  const candidates = (await q("select id, phone, sms_opted_out_at from public.clients where sms_opted_out_at is not null")).rows as
    Parameters<typeof isPhoneSuppressedPhoneWide>[0]["candidates"][number][];
  return isPhoneSuppressedPhoneWide({ candidates, phone: gate.normalizedPhone }) ? "phone_opted_out" : "send";
}

const EXPECTED: Record<Who, string> = {
  agreeing: "send",
  stopped: "client_opted_out",
  "never agreed": "client_no_consent",
  "shares a stopped number": "phone_opted_out",
};

async function decisions(q: UserQuery, clients: Record<Who, { id: string }>) {
  const out: Record<string, string> = {};
  for (const [who, c] of Object.entries(clients)) out[who] = await decide(q, c.id);
  return out;
}
const rows = async (q: UserQuery) =>
  (await q("select to_jsonb(c) as row from public.clients c where studio_id = $1 order by id", [studio.studioId])).rows;

async function renew(q: UserQuery, c: { id: string; phone: string }): Promise<number> {
  const keys = ledgerPhoneArgs(c.phone, SMS_HASH_TEST_ENV);
  if (!keys.ok) throw new Error("no synthetic keys");
  const args = [studio.studioId, c.id, c.phone, `${c.id}@harness.local`, JSON.stringify(keys.args.p_phone_hashes), keys.args.p_key_ids];
  const context = (await q("select public.sms_renewal_context($1,$2,$3,$4,$5::jsonb,$6::text[]) as r", args)).rows[0]!.r as { revision: string } | null;
  if (!context) return -1;
  const session = randomUUID();
  await q(
    `insert into public.client_portal_sessions (id, studio_id, client_id, session_token_hash, expires_at, scope)
     values ($1, $2, $3, encode(sha256(convert_to($1::uuid::text, 'UTF8')), 'hex'), now() + interval '1 hour', 'full')`,
    [session, studio.studioId, c.id],
  );
  return (await q("select public.renew_appointment_sms_consent($1,$2,$3,$4,$5::jsonb,$6::text[],$7,$8,$9,$10,$11) as r",
    [...args, context.revision, "Synthetic agreement", APPOINTMENT_SMS_CONSENT_VERSION, "client_portal", session])).rows[0]!.r as number;
}

describe("today's sender decides the same with the consent migrations and after a renewal", () => {
  it("before the eleven, after the eleven, after the rest and after a renewal, each client gets the same answer and no client row changes", () =>
    inRolledBackTx(async (q) => {
      await takeBack(q);
      const clients = await seedClients(q);
      const before = await rows(q);
      expect(await decisions(q, clients)).toEqual(EXPECTED);

      for (const step of [RELEASE, LATER]) {
        await putOn(q, step);
        expect(await decisions(q, clients)).toEqual(EXPECTED);
        expect(await rows(q)).toEqual(before);
      }

      expect(await renew(q, clients.agreeing)).toBe(2);
      for (const who of ["stopped", "shares a stopped number"] as const) expect(await renew(q, clients[who]), who).toBe(-1);
      expect(await decisions(q, clients)).toEqual(EXPECTED);
      expect(await rows(q)).toEqual(before);
    }), 120_000);

  it("today's STOP still stamps the client after a renewal, and the sender then refuses", () =>
    inRolledBackTx(async (q) => {
      const { agreeing } = await seedClients(q);
      expect(await renew(q, agreeing)).toBe(2);
      await baseAppStop(q, agreeing.phone, new Date().toISOString());
      expect(await decide(q, agreeing.id)).toBe("client_opted_out");
      expect(await renew(q, agreeing)).toBe(-1);
    }));
});
