import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readWaitlistStartOutcome } from "@/lib/sms/start-reply-waitlist";
import { resolveStudioSmsSender } from "@/lib/sms/studio-sender";
import { waitlistTextChoiceReader } from "@/lib/sms/waitlist-reconsent-store";
import { textChoiceSkip } from "@/lib/waitlist/delivery/text-choice";
import { closePool, seedStudio, type SeededStudio, type UserQuery } from "./helpers/harness";
import { inRolledBackTx, rpcOver } from "./helpers/deploy-first";

// The application reads a missing 0428 as "no choice" and texts, so 0428's DOWN must not run while an email-only choice would be
// forgotten at a studio that can still text. Each case runs the real files inside one rolled-back transaction.
const inner = (sql: string) => sql.replace(/^begin;$/m, "").replace(/^commit;$/m, "");
const UP = inner(readFileSync("supabase/migrations/0428_waitlist_sms_reconsent.sql", "utf8"));
const DOWN = inner(readFileSync("supabase/rollbacks/0428_waitlist_sms_reconsent.down.sql", "utf8"));

const SENDER = "+16045550692";
const PHONE = "+16045550691";
const NO_SHARED_SENDER: Record<string, string> = {};

let S: SeededStudio;
beforeAll(async () => {
  S = await seedStudio("reconsent-0428-down");
});
afterAll(async () => {
  await closePool();
});

async function approvedSender(q: UserQuery) {
  const hex = randomUUID().replace(/-/g, "");
  const r = await q(
    `insert into public.studio_sms_senders
       (studio_id, provider, status, country, claimed_phone_number, phone_number, phone_number_sid, messaging_service_sid,
        provisioning_claim_key, provisioning_claim_at, provisioning_claim_by_practitioner_id, provisioning_lease_generation, provisioned_at,
        last_test_ok_at)
     values ($1, 'twilio', 'active', 'CA', $2, $2, $3, $4, $5, now(), $6, 1, now(), now()) returning id`,
    [S.studioId, SENDER, `PN${hex}`, `MG${hex}`, `hone-sms-${hex}`, S.practitionerId],
  );
  await q(
    `insert into public.studio_sms_sender_campaign_bindings
       (studio_id, sender_id, phone_number, messaging_service_sid, campaign_sid, campaign_status, context, checked_at, verified_at)
     values ($1, $2, $3, $4, $5, 'verified', 'evidence', now(), now())`,
    [S.studioId, r.rows[0]!.id, SENDER, `MG${hex}`, "QE" + "9".repeat(32)],
  );
}
async function entry(q: UserQuery): Promise<string> {
  const id = randomUUID();
  await q(`set local session_replication_role = replica`);
  await q(
    `insert into public.new_client_waitlist_entries
       (id, studio_id, name, email, phone, status, source, joined_at, joined_at_provenance, sms_consent_at, sms_consent_source,
        sms_consent_text_version)
     values ($1, $2, 'Rollback entry', $3, $4, 'waiting', 'public_booking', now() - interval '1 day', 'form', now() - interval '1 day',
             'public_form', 'waitlist_sms_operational_v2')`,
    [id, S.studioId, `rb-0428-${id.slice(0, 8)}@harness.local`, PHONE],
  );
  await q(`set local session_replication_role = origin`);
  return id;
}
async function choose(q: UserQuery, entryId: string, choice: "texts" | "email_only") {
  await q(
    `insert into public.waitlist_sms_reconsent_events
       (studio_id, entry_id, nonce_hash, phone_hash, hash_key_id, sender_e164, wording_text, wording_version, choice, verification_method,
        ledger_watermark)
     values ($1, $2, $3, $4, 'k1', $5, 'Rollback test wording', 'waitlist_sms_reconsent_v4', $6, $7, 0)`,
    [S.studioId, entryId, randomBytes(32), randomBytes(32), SENDER, choice, choice === "texts" ? "sms_otp" : "signed_link"],
  );
}
// Choices other suites left on the shared stack belong to other studios; pause those so only this studio's state decides.
async function pauseOtherStudiosWithEmailOnly(q: UserQuery) {
  const r = await q(
    `select distinct l.studio_id from (
       select distinct on (r.studio_id, r.entry_id) r.studio_id, r.choice from public.waitlist_sms_reconsent_events r
        order by r.studio_id, r.entry_id, r.verified_at desc, r.id desc) l
      where l.choice = 'email_only' and l.studio_id <> $1 and not public.studio_sms_paused(l.studio_id)`,
    [S.studioId],
  );
  for (const row of r.rows) await q(`select public.set_studio_sms_pause($1, true, 'ops-handle', 'rollback test')`, [row.studio_id]);
}
const pause = (q: UserQuery) => q(`select public.set_studio_sms_pause($1, true, 'ops-handle', 'before 0428 down')`, [S.studioId]);
const has0428 = async (q: UserQuery) =>
  (await q(`select to_regclass('public.waitlist_sms_reconsent_events') is not null as r`)).rows[0]!.r as boolean;
async function runDown(q: UserQuery): Promise<{ code?: string; detail?: string } | null> {
  await q(`savepoint down`);
  try {
    await q(DOWN);
    await q(`release savepoint down`);
    return null;
  } catch (e) {
    await q(`rollback to savepoint down`);
    return e as { code?: string; detail?: string };
  }
}
const choice = (q: UserQuery, entryId: string) => waitlistTextChoiceReader(rpcOver(q), { studioId: S.studioId, entryId })();
const sender = (q: UserQuery) => resolveStudioSmsSender(rpcOver(q) as never, S.studioId, NO_SHARED_SENDER);

describe("0428 down refuses to forget an email-only choice at a studio that can still text", () => {
  it("refused: an unpaused studio with an email-only choice. Nothing is dropped and the choice still holds", async () => {
    await inRolledBackTx(async (q) => {
      await approvedSender(q);
      const e = await entry(q);
      await choose(q, e, "email_only");
      const refused = await runDown(q);
      expect(refused?.code).toBe("55000");
      expect(refused?.detail).toContain(S.studioId);
      expect(await has0428(q)).toBe(true);
      expect(await textChoiceSkip(() => choice(q, e))).toBe("no_consent");
    });
  });

  it("the latest choice decides: email only, then texts, is not refused", async () => {
    await inRolledBackTx(async (q) => {
      await pauseOtherStudiosWithEmailOnly(q);
      const e = await entry(q);
      await choose(q, e, "email_only");
      await choose(q, e, "texts");
      expect(await runDown(q)).toBeNull();
      expect(await has0428(q)).toBe(false);
    });
  });

  it("paused first: the down runs, and the email-only client gets no text, no waitlist START claim and no page after it", async () => {
    await inRolledBackTx(async (q) => {
      await pauseOtherStudiosWithEmailOnly(q);
      await approvedSender(q);
      const e = await entry(q);
      await choose(q, e, "email_only");
      await pause(q);
      expect(await runDown(q)).toBeNull();
      expect(await has0428(q)).toBe(false);
      expect(await choice(q, e)).toEqual({ ok: true, emailOnly: false });
      expect(await sender(q)).toEqual({ ok: false, reason: "no_active_sender" });
      expect(await readWaitlistStartOutcome(rpcOver(q) as never, PHONE, SENDER)).toEqual({ ok: false });
      expect(await runDown(q)).toBeNull();
      await q(UP);
      expect(await choice(q, e)).toEqual({ ok: true, emailOnly: false });
    });
  });

  it("control: with nothing to forget the down runs on an unpaused studio, whose sender still resolves", async () => {
    await inRolledBackTx(async (q) => {
      await pauseOtherStudiosWithEmailOnly(q);
      await approvedSender(q);
      await entry(q);
      expect(await runDown(q)).toBeNull();
      expect(await sender(q)).toMatchObject({ ok: true, source: "studio", account: { owner: "legacy" }, senderE164: SENDER });
    });
  });
});
