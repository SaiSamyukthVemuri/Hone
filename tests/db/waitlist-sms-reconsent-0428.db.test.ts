import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import { Client } from "pg";
import { adminQuery, adminTx, asRole, closePool, resolveLocalDbUrl, seedStudio, type SeededStudio, type UserQuery } from "./helpers/harness";
import { waitlistSmsEligibilitySkip } from "@/lib/waitlist/prospect-sms-consent";
import { registerStudioSenderNumbers } from "./helpers/sms-studio-sender-numbers";
import { ledgerPhoneArgs } from "@/lib/sms/phone-hash";
import { SMS_HASH_TEST_KEY_1 } from "@/tests/stubs/sms-hash-test-env";
const STUDIO_SENDER = "+15555550601";
const SHARED = "+15555550699";
const PHONE = "+16045550611";
const K1 = { SMS_PHONE_HASH_KEYS: JSON.stringify({ k1: SMS_HASH_TEST_KEY_1 }), SMS_PHONE_HASH_ACTIVE_KEY: "k1" };
const OWN_SENDER: Record<"A" | "B", string> = { A: "+15555550602", B: "+15555550603" };
const wordingFor = (sender: string) => `Yes, Studio may text me from ${sender} about its waitlist. (test wording)`;
const VERSION = "waitlist_sms_reconsent_v4";
const EMAIL_ONLY_WORDING = "Email only: Studio will send me its waitlist messages by email, not by text. (test wording)";
const ownSender = (studio: SeededStudio) => (studio === A ? OWN_SENDER.A : OWN_SENDER.B);
async function seedApprovedSender(studio: SeededStudio, phone: string) {
  const hex = randomUUID().replace(/-/g, "");
  const r = await adminQuery(
    `insert into public.studio_sms_senders
       (studio_id, provider, status, country, claimed_phone_number, phone_number, phone_number_sid,
        messaging_service_sid, provisioning_claim_key, provisioning_claim_at,
        provisioning_claim_by_practitioner_id, provisioning_lease_generation, provisioned_at, last_test_ok_at)
     values ($1, 'twilio', 'active', 'CA', $2, $2, $3, $4, $5, now(), $6, 1, now(), now())
     returning id`,
    [studio.studioId, phone, `PN${hex}`, `MG${hex}`, `hone-sms-${hex}`, studio.practitionerId],
  );
  await adminQuery(
    `insert into public.studio_sms_sender_campaign_bindings
       (studio_id, sender_id, phone_number, messaging_service_sid, campaign_sid, campaign_status, context, checked_at, verified_at)
     values ($1, $2, $3, $4, $5, 'verified', 'evidence', now(), now())`,
    [studio.studioId, r.rows[0].id, phone, `MG${hex}`, "QE" + "9".repeat(32)],
  );
}
type Env = Record<string, string>;
const ROLLBACK = new Error("rollback");
async function rolledBack(fn: (q: UserQuery) => Promise<void>) {
  try {
    await adminTx(async (q) => {
      await fn(q);
      throw ROLLBACK;
    });
  } catch (e) {
    if (e !== ROLLBACK) throw e;
  }
}
const hashArgs = (env: Env, phone: string) => {
  const r = ledgerPhoneArgs(phone, env);
  if (!r.ok) throw new Error("keyring");
  return r.args;
};
const nonce = () => randomBytes(32);
async function keyword(q: UserQuery, env: Env, sender: string, phone: string, kind: "stop" | "start") {
  const a = hashArgs(env, phone);
  const r = await q(`select public.record_sms_keyword($1, $2, $3, $4, $5::jsonb, $6, $7::text[]) as r`, [
    sender, phone, kind, `SM${randomUUID().replace(/-/g, "")}`, JSON.stringify(a.p_phone_hashes), a.p_active_key_id, a.p_key_ids,
  ]);
  expect(["recorded", "restored"], `${kind}: ${String(r.rows[0].r)}`).toContain(String(r.rows[0].r));
  if (kind === "stop") expect(String(r.rows[0].r)).toBe("recorded");
  return (await q(`select max(occurred_at) as at from public.sms_keyword_events`)).rows[0].at as Date;
}
async function entry(q: UserQuery, studio: SeededStudio, phone = PHONE, consent = true): Promise<string> {
  const id = randomUUID();
  await q(`set local session_replication_role = replica`);
  await q(
    `insert into public.new_client_waitlist_entries
       (id, studio_id, name, email, phone, status, source, joined_at, joined_at_provenance, sms_consent_at, sms_consent_source, sms_consent_text_version)
     values ($1, $2, 'Reconsent Row', $3, $4, 'waiting', 'public_booking', now() - interval '1 day', 'form',
             case when $5 then now() - interval '1 day' end, case when $5 then 'public_form' end,
             case when $5 then 'waitlist_sms_operational_v2' end)`,
    [id, studio.studioId, `reconsent-${id.slice(0, 8)}@harness.local`, phone, consent],
  );
  await q(`set local session_replication_role = origin`);
  return id;
}
async function stampEntry(q: UserQuery, entryId: string, at: Date, source: "twilio_stop" | "practitioner") {
  await q(`set local session_replication_role = replica`);
  await q(`update public.new_client_waitlist_entries set sms_opted_out_at = $2, sms_opt_out_source = $3 where id = $1`, [entryId, at, source]);
  await q(`set local session_replication_role = origin`);
}
type State = { paused: boolean; nonce_used: boolean; email_only: boolean };
async function state(q: UserQuery, studio: SeededStudio, entryId: string, n: Buffer | null = null): Promise<State> {
  return (await q(`select public.waitlist_sms_reconsent_state($1, $2, $3::bytea) as s`, [studio.studioId, entryId, n])).rows[0].s as State;
}
async function begin(q: UserQuery, studio: SeededStudio, entryId: string, n: Buffer, env: Env = K1, phone = PHONE) {
  const a = hashArgs(env, phone);
  return String(
    (
      await q(`select public.begin_waitlist_sms_reconsent($1, $2, $3::jsonb, $4::text[], $5, $6::bytea) as r`, [
        studio.studioId, entryId, JSON.stringify(a.p_phone_hashes), a.p_key_ids, a.p_active_key_id, n,
      ])
    ).rows[0].r,
  );
}
async function record(
  q: UserQuery,
  studio: SeededStudio,
  entryId: string,
  n: Buffer,
  env: Env = K1,
  expected = PHONE,
  wording = wordingFor(ownSender(studio)),
) {
  const a = hashArgs(env, expected);
  return String(
    (
      await q(`select public.record_waitlist_sms_reconsent($1, $2, $3, $4::jsonb, $5::text[], $6, $7::bytea, $8, $9) as r`, [
        studio.studioId, entryId, expected, JSON.stringify(a.p_phone_hashes), a.p_key_ids, a.p_active_key_id, n, wording, VERSION,
      ])
    ).rows[0].r,
  );
}
async function emailOnly(q: UserQuery, studio: SeededStudio, entryId: string, n: Buffer = nonce(), expected = PHONE, env: Env = K1) {
  const a = hashArgs(env, expected);
  return String(
    (
      await q(`select public.record_waitlist_sms_email_only($1, $2, $3, $4::jsonb, $5::text[], $6, $7::bytea, $8, $9) as r`, [
        studio.studioId, entryId, expected, JSON.stringify(a.p_phone_hashes), a.p_key_ids, a.p_active_key_id, n, EMAIL_ONLY_WORDING, VERSION,
      ])
    ).rows[0].r,
  );
}
async function permissionFacts(q: UserQuery, studio: SeededStudio, phone = PHONE) {
  const a = hashArgs(K1, phone);
  return (
    await q(`select public.sms_send_permission_facts($1, $2, null, $3::jsonb, $4::text[]) as f`, [
      studio.studioId, phone, JSON.stringify(a.p_phone_hashes), a.p_key_ids,
    ])
  ).rows[0].f;
}
async function reconsent(q: UserQuery, studio: SeededStudio, entryId: string, env: Env = K1) {
  const n = nonce();
  expect(await begin(q, studio, entryId, n, env)).toBe("ok");
  expect(await record(q, studio, entryId, n, env)).toBe("recorded");
  return n;
}
let A: SeededStudio, B: SeededStudio;
let ledgerBefore = 0;
beforeAll(async () => {
  ledgerBefore = Number((await adminQuery(`select coalesce(max(seq), 0)::bigint as s from public.sms_keyword_events`)).rows[0].s);
  await registerStudioSenderNumbers("reconsent-0428", [STUDIO_SENDER]);
  A = await seedStudio("hon93-reconsent-a");
  B = await seedStudio("hon93-reconsent-b");
  await seedApprovedSender(A, OWN_SENDER.A);
  await seedApprovedSender(B, OWN_SENDER.B);
});
afterAll(async () => {
  await adminTx(async (q) => {
    await q(`set local session_replication_role = replica`);
    await q(`delete from public.sms_keyword_events where seq > $1`, [ledgerBefore]);
  });
  await closePool();
});
describe("NO LIFT (owner decision, 7 Dec 2026): nothing here reads or reveals a STOP", () => {
  it("the state carries no STOP fact: a STOPped and a never-STOPped entry read the same", async () => {
    await rolledBack(async (q) => {
      const stopped = await entry(q, A);
      const clean = await entry(q, A, "+16045550612");
      const at = await keyword(q, K1, STUDIO_SENDER, PHONE, "stop");
      await stampEntry(q, stopped, at, "twilio_stop");
      const s = await state(q, A, stopped);
      expect(s).toEqual({ paused: false, nonce_used: false, email_only: false });
      expect(await state(q, A, clean)).toEqual(s);
    });
  });
  it("a code request is refused for no STOP reason: STOPped, never-STOPped, shared-number-STOPped and practitioner-withdrawn all get ok", async () => {
    await rolledBack(async (q) => {
      const phones = ["+16045550621", "+16045550622", "+16045550623", "+16045550624"];
      const ids = [];
      for (const p of phones) ids.push(await entry(q, A, p));
      await keyword(q, K1, STUDIO_SENDER, phones[0], "stop");
      await keyword(q, K1, SHARED, phones[2], "stop");
      await stampEntry(q, ids[3], new Date(), "practitioner");
      for (let i = 0; i < phones.length; i++) expect(await begin(q, A, ids[i], nonce(), K1, phones[i]), phones[i]).toBe("ok");
    });
  });
  it("a recorded texts choice changes no STOP fact: the ledger, the stamps and the send-permission facts read the same", async () => {
    await rolledBack(async (q) => {
      const e = await entry(q, A);
      const other = await entry(q, B);
      const at = await keyword(q, K1, STUDIO_SENDER, PHONE, "stop");
      await stampEntry(q, e, at, "twilio_stop");
      await stampEntry(q, other, at, "twilio_stop");
      const rows = async () =>
        (await q(`select id, sms_opted_out_at, sms_opt_out_source, sms_consent_at from public.new_client_waitlist_entries where id = any($1::uuid[]) order by id`, [[e, other]])).rows;
      const ledger = async () => Number((await q(`select count(*)::int as n from public.sms_keyword_events`)).rows[0].n);
      const consents = async () => Number((await q(`select count(*)::int as n from public.sms_consent_events`)).rows[0].n);
      const before = [await rows(), await ledger(), await consents(), await permissionFacts(q, A), await permissionFacts(q, B)];
      await reconsent(q, A, e);
      expect([await rows(), await ledger(), await consents(), await permissionFacts(q, A), await permissionFacts(q, B)]).toEqual(before);
    });
  });
});
describe("ORDER: by ledger sequence", () => {
  it("a STOP between the code request and the approval refuses the approval", async () => {
    await rolledBack(async (q) => {
      const e = await entry(q, A);
      const n = nonce();
      expect(await begin(q, A, e, n)).toBe("ok");
      await keyword(q, K1, STUDIO_SENDER, PHONE, "stop");
      expect(await record(q, A, e, n)).toBe("stopped_since");
    });
  });
  it("an approved link cannot be reused for another code", async () => {
    await rolledBack(async (q) => {
      const e = await entry(q, A);
      const n = await reconsent(q, A, e);
      expect(await begin(q, A, e, n)).toBe("used");
    });
  });
  it("the code request holds a SHARE lock on the ledger, so no STOP can commit under its watermark", async () => {
    await rolledBack(async (q) => {
      const e = await entry(q, A);
      await keyword(q, K1, STUDIO_SENDER, PHONE, "stop");
      expect(await begin(q, A, e, nonce())).toBe("ok");
      const locks = await q(
        `select mode from pg_locks where relation = 'public.sms_keyword_events'::regclass and pid = pg_backend_pid() and granted`,
      );
      expect(locks.rows.map((r) => r.mode)).toContain("ShareLock");
    });
  });
});
describe("SINGLE USE, and the number", () => {
  it("an approved link is single use", async () => {
    await rolledBack(async (q) => {
      const e = await entry(q, A);
      const n = await reconsent(q, A, e);
      expect(await record(q, A, e, n)).toBe("used");
      expect((await state(q, A, e, n)).nonce_used).toBe(true);
    });
  });
  it("a number changed since the code records nothing", async () => {
    await rolledBack(async (q) => {
      const e = await entry(q, A);
      const n = nonce();
      expect(await begin(q, A, e, n)).toBe("ok");
      await q(`set local session_replication_role = replica`);
      await q(`update public.new_client_waitlist_entries set phone = '+16045550699' where id = $1`, [e]);
      await q(`set local session_replication_role = origin`);
      expect(await record(q, A, e, n)).toBe("number_changed");
    });
  });
  it("an approval with no code request on this link records nothing; an unknown entry is not_found", async () => {
    await rolledBack(async (q) => {
      const e = await entry(q, A);
      expect(await begin(q, A, e, nonce())).toBe("ok");
      expect(await record(q, A, e, nonce())).toBe("no_attempt");
      expect(await begin(q, A, randomUUID(), nonce())).toBe("not_found");
      expect(await record(q, A, randomUUID(), nonce())).toBe("not_found");
    });
  });
});
describe("THE CODE REQUEST", () => {
  it("a paused studio sends no code", async () => {
    await rolledBack(async (q) => {
      const e = await entry(q, A);
      await q(`select public.set_studio_sms_pause($1, true, 'ops-handle', 'test pause')`, [A.studioId]);
      expect(await begin(q, A, e, nonce())).toBe("paused");
    });
  });
  it("three codes per link a day, five per number a day", async () => {
    await rolledBack(async (q) => {
      const e = await entry(q, A);
      const n = nonce();
      for (let i = 0; i < 3; i++) expect(await begin(q, A, e, n)).toBe("ok");
      expect(await begin(q, A, e, n)).toBe("rate_limited");
      expect(await begin(q, A, e, nonce())).toBe("ok");
      expect(await begin(q, A, e, nonce())).toBe("ok");
      expect(await begin(q, A, e, nonce())).toBe("rate_limited");
    });
  });
  it("a recorded texts choice does not block a later code request on a new link", async () => {
    await rolledBack(async (q) => {
      const e = await entry(q, A);
      await reconsent(q, A, e);
      expect(await begin(q, A, e, nonce())).toBe("ok");
    });
  });
});
describe("EMAIL ONLY (owner decision, 7 Dec 2026)", () => {
  it("is recorded from the link without a code; the latest choice wins either way", async () => {
    await rolledBack(async (q) => {
      const e = await entry(q, A);
      expect(await emailOnly(q, A, e)).toBe("recorded");
      expect((await state(q, A, e)).email_only).toBe(true);
      await reconsent(q, A, e);
      expect((await state(q, A, e)).email_only).toBe(false);
      expect(await emailOnly(q, A, e)).toBe("recorded");
      expect((await state(q, A, e)).email_only).toBe(true);
    });
  });
  it("is never an opt-out stamp or a STOP: the entry, the ledger, another entry and the appointment facts are untouched", async () => {
    await rolledBack(async (q) => {
      const e = await entry(q, A);
      const other = await entry(q, B);
      const rows = async () =>
        (await q(`select id, sms_opted_out_at, sms_opt_out_source, sms_consent_at from public.new_client_waitlist_entries where id = any($1::uuid[]) order by id`, [[e, other]])).rows;
      const ledger = async () => Number((await q(`select count(*)::int as n from public.sms_keyword_events`)).rows[0].n);
      const before = [await rows(), await ledger(), await permissionFacts(q, A)];
      expect(await emailOnly(q, A, e)).toBe("recorded");
      expect([await rows(), await ledger(), await permissionFacts(q, A)]).toEqual(before);
      expect((await state(q, B, other)).email_only).toBe(false);
    });
  });
  it("single use per link, compare-and-set on the number, unknown entry, no sender", async () => {
    await rolledBack(async (q) => {
      const e = await entry(q, A);
      const n = nonce();
      expect(await emailOnly(q, A, e, n)).toBe("recorded");
      expect(await emailOnly(q, A, e, n)).toBe("used");
      expect(await emailOnly(q, A, e, nonce(), "+16045550698")).toBe("number_changed");
      expect(await emailOnly(q, A, randomUUID())).toBe("not_found");
      await q(`update public.studio_sms_sender_campaign_bindings set campaign_status = 'failed', verified_at = null where studio_id = $1`, [A.studioId]);
      expect(await emailOnly(q, A, e)).toBe("no_sender");
    });
  });
  it("stores the wording, the link method and no number", async () => {
    await rolledBack(async (q) => {
      const e = await entry(q, A);
      expect(await emailOnly(q, A, e)).toBe("recorded");
      const row = (await q(`select to_jsonb(r) as r from public.waitlist_sms_reconsent_events r where entry_id = $1`, [e])).rows[0].r;
      expect(JSON.stringify(row)).not.toContain(PHONE.slice(2));
      expect(row).toMatchObject({ choice: "email_only", verification_method: "signed_link", wording_text: EMAIL_ONLY_WORDING, sender_e164: OWN_SENDER.A });
    });
  });
  it("the table ties the method to the choice", async () => {
    await rolledBack(async (q) => {
      const e = await entry(q, A);
      for (const [choice, method] of [["email_only", "sms_otp"], ["texts", "signed_link"]]) {
        await q(`savepoint tie`);
        await expect(
          q(
            `insert into public.waitlist_sms_reconsent_events
               (studio_id, entry_id, nonce_hash, phone_hash, hash_key_id, sender_e164, wording_text, wording_version, choice, verification_method, ledger_watermark)
             values ($1, $2, $3::bytea, $3::bytea, 'k1', $4, 'w', 'v', $5, $6, 0)`,
            [A.studioId, e, `\\x${randomBytes(32).toString("hex")}`, OWN_SENDER.A, choice, method],
          ),
        ).rejects.toMatchObject({ code: "23514" });
        await q(`rollback to savepoint tie`);
      }
    });
  });
});
describe("THE START REPLY READ (owner decision, 7 Dec 2026: the START reply says what happened)", () => {
  type Row = { studio_id: string; phone: string; sms_consent_at: Date | null; sms_opted_out_at: Date | null; email_only: boolean };
  const agreed = (r: Row) =>
    waitlistSmsEligibilitySkip({
      sms_consent_at: r.sms_consent_at?.toISOString() ?? null,
      sms_opted_out_at: r.sms_opted_out_at?.toISOString() ?? null,
    }) === null;
  const read = async (q: UserQuery, sender: string, phone = PHONE) =>
    (await q(`select * from public.waitlist_start_reply_entries($1, $2)`, [sender, phone])).rows as Row[];
  const verify = async (q: UserQuery, id: string) => {
    await q(`set local session_replication_role = replica`);
    await q(`update public.new_client_waitlist_entries set mobile_verified_at = now() where id = $1`, [id]);
    await q(`set local session_replication_role = origin`);
  };
  it("the studio holding the number: its open entries with the facts delivery judges (consent alone, as delivery), the latest choice", async () => {
    await rolledBack(async (q) => {
      const verified = await entry(q, A);
      await verify(q, verified);
      const unverified = await entry(q, A, "+16045550612");
      const noConsent = await entry(q, A, "+16045550613", false);
      await verify(q, noConsent);
      const removed = await entry(q, A, "+16045550614");
      await q(`set local session_replication_role = replica`);
      await q(`update public.new_client_waitlist_entries set status = 'removed', removed_at = now(), removed_by_practitioner_id = $2 where id = $1`, [removed, A.practitionerId]);
      await q(`set local session_replication_role = origin`);
      await entry(q, B);
      const rows: Row[] = [];
      for (const phone of [PHONE, "+16045550612", "+16045550613", "+16045550614"]) rows.push(...(await read(q, OWN_SENDER.A, phone)));
      expect(rows.every((r) => r.studio_id === A.studioId)).toBe(true);
      const byPhone = Object.fromEntries(rows.map((r) => [r.phone, r]));
      expect(byPhone[PHONE]).toMatchObject({ email_only: false });
      expect(agreed(byPhone[PHONE]!)).toBe(true);
      expect(agreed(byPhone["+16045550612"]!)).toBe(true);
      expect(Object.keys(byPhone["+16045550612"]!).sort()).toEqual([
        "email_only", "entry_id", "phone", "sms_consent_at", "sms_consent_text_version", "sms_opted_out_at", "studio_id",
      ]);
      expect(byPhone["+16045550612"]).toMatchObject({ entry_id: unverified, sms_consent_text_version: expect.any(String) });
      expect(agreed(byPhone["+16045550613"]!)).toBe(false);
      expect(byPhone["+16045550614"]).toBeUndefined();
      expect(unverified).toBeTruthy();
      expect(await emailOnly(q, A, verified)).toBe("recorded");
      expect((await read(q, OWN_SENDER.A)).find((r) => r.phone === PHONE)).toMatchObject({ email_only: true });
    });
  });
  it("only the replying phone's entries, matched as delivery normalizes it", async () => {
    await rolledBack(async (q) => {
      await entry(q, A, "(604) 555-0611");
      await entry(q, A, "+16045550612");
      const rows = await read(q, OWN_SENDER.A, PHONE);
      expect(rows.map((r) => r.phone)).toEqual(["(604) 555-0611"]);
      expect(await read(q, OWN_SENDER.A, "not a phone")).toEqual([]);
    });
  });
  it("1001 other open entries at the studio: the replying phone's entry is still found, inside PostgREST's 1000-row cap", async () => {
    await rolledBack(async (q) => {
      await q(`set local session_replication_role = replica`);
      await q(
        `insert into public.new_client_waitlist_entries
           (id, studio_id, name, email, phone, status, source, joined_at, joined_at_provenance, sms_consent_at, sms_consent_source, sms_consent_text_version)
         select gen_random_uuid(), $1, 'Cap Row', 'cap-' || g || '@harness.local', '+1604556' || lpad(g::text, 4, '0'), 'waiting',
                'public_booking', now() - interval '2 days', 'form', now() - interval '2 days', 'public_form', 'waitlist_sms_operational_v2'
           from generate_series(1, 1001) g`,
        [A.studioId],
      );
      await q(`set local session_replication_role = origin`);
      await entry(q, A);
      const rows = (await q(`select * from public.waitlist_start_reply_entries($1, $2) limit 1000`, [OWN_SENDER.A, PHONE])).rows as Row[];
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ studio_id: A.studioId, phone: PHONE, email_only: false });
    });
  });
  it("a number no studio holds, or the shared number: nothing", async () => {
    await rolledBack(async (q) => {
      await entry(q, A);
      expect(await read(q, SHARED)).toEqual([]);
      expect(await read(q, "+15555550698")).toEqual([]);
    });
  });
  it("service_role reads the entry ids and consent wording through the function, never the table it cannot select", async () => {
    await rolledBack(async (q) => {
      const id = await entry(q, A);
      await q(`set local role service_role`);
      await q(`savepoint direct`);
      await expect(q(`select id from public.new_client_waitlist_entries where id = $1`, [id])).rejects.toMatchObject({ code: "42501" });
      await q(`rollback to savepoint direct`);
      const rows = (await q(`select entry_id, sms_consent_text_version from public.waitlist_start_reply_entries($1, $2)`, [OWN_SENDER.A, PHONE])).rows;
      expect(rows).toEqual([{ entry_id: id, sms_consent_text_version: expect.any(String) }]);
      await q(`reset role`);
    });
  });
  it("service_role only", async () => {
    for (const role of ["anon", "authenticated"]) {
      const r = await adminQuery(`select has_function_privilege($1, 'public.waitlist_start_reply_entries(text, text)', 'execute') as ok`, [role]);
      expect(r.rows[0].ok, role).toBe(false);
    }
  });
});
describe("APPOINTMENT TEXTS are untouched", () => {
  it("sms_send_permission_facts reads the same before and after a texts choice, and no consent row is written", async () => {
    await rolledBack(async (q) => {
      const e = await entry(q, A);
      await keyword(q, K1, STUDIO_SENDER, PHONE, "stop");
      const consents = async () => Number((await q(`select count(*)::int as n from public.sms_consent_events`)).rows[0].n);
      const before = [await permissionFacts(q, A), await consents()];
      await reconsent(q, A, e);
      expect([await permissionFacts(q, A), await consents()]).toEqual(before);
    });
  });
  it("stores no number: the rows hold a 32-byte hash and a key id", async () => {
    await rolledBack(async (q) => {
      const e = await entry(q, A);
      await reconsent(q, A, e);
      const row = (await q(`select to_jsonb(r) as r from public.waitlist_sms_reconsent_events r where entry_id = $1`, [e])).rows[0].r;
      expect(JSON.stringify(row)).not.toContain(PHONE.slice(2));
      expect(row).toMatchObject({ hash_key_id: "k1", wording_text: wordingFor(OWN_SENDER.A), wording_version: VERSION, sender_e164: OWN_SENDER.A, choice: "texts", verification_method: "sms_otp" });
    });
  });
});
describe("STORE: append-only, erased with the entry, private", () => {
  it("refuses update and delete, and deleting the entry deletes its rows", async () => {
    await rolledBack(async (q) => {
      const e = await entry(q, A);
      await reconsent(q, A, e);
      await expect(q(`update public.waitlist_sms_reconsent_events set wording_version = 'x' where entry_id = $1`, [e])).rejects.toMatchObject({ code: "23514" });
    });
    await rolledBack(async (q) => {
      const e = await entry(q, A);
      await reconsent(q, A, e);
      await expect(q(`delete from public.waitlist_sms_reconsent_attempts where entry_id = $1`, [e])).rejects.toMatchObject({ code: "23514" });
    });
    await rolledBack(async (q) => {
      const e = await entry(q, A);
      await reconsent(q, A, e);
      expect(await emailOnly(q, A, e)).toBe("recorded");
      await q(`delete from public.new_client_waitlist_entries where id = $1`, [e]);
      const n = await q(
        `select (select count(*) from public.waitlist_sms_reconsent_events where entry_id = $1)
              + (select count(*) from public.waitlist_sms_reconsent_attempts where entry_id = $1) as n`,
        [e],
      );
      expect(Number(n.rows[0].n)).toBe(0);
    });
  });
  it("no API role reads the tables; only service_role runs the functions", async () => {
    for (const role of ["anon", "authenticated", "service_role"] as const) {
      for (const t of ["waitlist_sms_reconsent_events", "waitlist_sms_reconsent_attempts"]) {
        await expect(asRole(role, (q) => q(`select 1 from public.${t} limit 1`))).rejects.toMatchObject({ code: "42501" });
      }
    }
    for (const role of ["anon", "authenticated"] as const) {
      await expect(asRole(role, (q) => q(`select public.waitlist_sms_reconsent_state($1, $2, null)`, [A.studioId, randomUUID()]))).rejects.toMatchObject({
        code: "42501",
      });
      await expect(
        asRole(role, (q) =>
          q(`select public.record_waitlist_sms_email_only($1, $2, 'x', '[]'::jsonb, array['k1'], 'k1', null, 'w', 'v')`, [A.studioId, randomUUID()]),
        ),
      ).rejects.toMatchObject({ code: "42501" });
    }
    const s = await asRole("service_role", (q) => q(`select public.waitlist_sms_reconsent_state($1, $2, null) as s`, [A.studioId, randomUUID()]));
    expect(s.rows[0].s).toEqual({ paused: false, nonce_used: false, email_only: false });
  });
});
describe("CONCURRENCY: a STOP during the code request waits briefly, then commits and blocks the record", () => {
  it("the STOP waits on the SHARE lock only while the begin is open, then records above the watermark", async () => {
    const phone = `+1604555${String(Math.floor(Math.random() * 10000)).padStart(4, "0")}`;
    const e = await adminTx((q) => entry(q, A, phone));
    const holder = new Client({ connectionString: resolveLocalDbUrl() });
    const stopper = new Client({ connectionString: resolveLocalDbUrl() });
    await holder.connect();
    await stopper.connect();
    try {
      await adminTx(async (q) => {
        const at = await keyword(q, K1, STUDIO_SENDER, phone, "stop");
        await stampEntry(q, e, at, "twilio_stop");
      });
      const n = nonce();
      const a = hashArgs(K1, phone);
      await holder.query("begin");
      const begun = await holder.query(`select public.begin_waitlist_sms_reconsent($1, $2, $3::jsonb, $4::text[], $5, $6::bytea) as r`, [
        A.studioId, e, JSON.stringify(a.p_phone_hashes), a.p_key_ids, a.p_active_key_id, n,
      ]);
      expect(String(begun.rows[0].r)).toBe("ok");
      const stopperPid = (await stopper.query(`select pg_backend_pid() as pid`)).rows[0].pid as number;
      const started = Date.now();
      const stop = stopper.query(`select public.record_sms_keyword($1, $2, 'stop', $3, $4::jsonb, $5, $6::text[]) as r`, [
        STUDIO_SENDER, phone, `SM${randomUUID().replace(/-/g, "")}`, JSON.stringify(a.p_phone_hashes), a.p_active_key_id, a.p_key_ids,
      ]);
      let waiting = false;
      for (let i = 0; i < 50 && !waiting; i++) {
        const w = await adminQuery(`select wait_event_type from pg_stat_activity where pid = $1`, [stopperPid]);
        waiting = w.rows[0]?.wait_event_type === "Lock";
        if (!waiting) await new Promise((r) => setTimeout(r, 20));
      }
      expect(waiting, "the STOP should wait on the SHARE lock").toBe(true);
      const held = Date.now();
      await holder.query("commit");
      const recorded = await stop;
      const waited = Date.now() - started;
      expect(String(recorded.rows[0].r)).toBe("recorded");
      expect(waited).toBeLessThan(held - started + 2000);
      expect(await adminTx((q) => record(q, A, e, n, K1, phone))).toBe("stopped_since");
    } finally {
      await holder.query("rollback").catch(() => undefined);
      await holder.end();
      await stopper.end();
      await adminQuery(`delete from public.new_client_waitlist_entries where id = $1`, [e]);
    }
  });
});
describe("CONCURRENCY: the shared limits hold under two concurrent code requests", () => {
  const randomPhone = () => `+1604556${String(Math.floor(Math.random() * 10000)).padStart(4, "0")}`;
  async function committedEntry(studio: SeededStudio, phone: string) {
    return adminTx((q) => entry(q, studio, phone));
  }
  async function seedAttempts(studio: SeededStudio, entryId: string, count: number, phone: string | null) {
    for (let i = 0; i < count; i++) {
      const hash = phone ? Buffer.from(hashArgs(K1, phone).p_phone_hashes[0].hash, "hex") : randomBytes(32);
      await adminQuery(
        `insert into public.waitlist_sms_reconsent_attempts (studio_id, entry_id, nonce_hash, phone_hash, hash_key_id, ledger_watermark)
         values ($1, $2, $3, $4, 'k1', 0)`,
        [studio.studioId, entryId, nonce(), hash],
      );
    }
  }
  async function race(first: { studio: SeededStudio; entryId: string; phone: string }, second: { studio: SeededStudio; entryId: string; phone: string }) {
    const c1 = new Client({ connectionString: resolveLocalDbUrl() });
    const c2 = new Client({ connectionString: resolveLocalDbUrl() });
    await c1.connect();
    await c2.connect();
    const call = (c: Client, s: { studio: SeededStudio; entryId: string; phone: string }) => {
      const a = hashArgs(K1, s.phone);
      return c.query(`select public.begin_waitlist_sms_reconsent($1, $2, $3::jsonb, $4::text[], $5, $6::bytea) as r`, [
        s.studio.studioId, s.entryId, JSON.stringify(a.p_phone_hashes), a.p_key_ids, a.p_active_key_id, nonce(),
      ]);
    };
    try {
      await c1.query("begin");
      const r1 = String((await call(c1, first)).rows[0].r);
      await c2.query("begin");
      const p2 = call(c2, second);
      await new Promise((r) => setTimeout(r, 300));
      await c1.query("commit");
      const r2 = String((await p2).rows[0].r);
      await c2.query("commit");
      return [r1, r2];
    } finally {
      await c1.query("rollback").catch(() => undefined);
      await c2.query("rollback").catch(() => undefined);
      await c1.end();
      await c2.end();
    }
  }
  it("per studio: at 29 codes this hour, two requests for different entries and numbers let exactly one through", async () => {
    const C = await seedStudio("hon93-reconsent-race-studio");
    const p1 = randomPhone();
    const p2 = randomPhone();
    const seed = await committedEntry(C, randomPhone());
    const e1 = await committedEntry(C, p1);
    const e2 = await committedEntry(C, p2);
    try {
      await adminTx(async (q) => {
        await keyword(q, K1, STUDIO_SENDER, p1, "stop");
        await keyword(q, K1, STUDIO_SENDER, p2, "stop");
      });
      await seedAttempts(C, seed, 29, null);
      const results = await race({ studio: C, entryId: e1, phone: p1 }, { studio: C, entryId: e2, phone: p2 });
      expect(results.sort()).toEqual(["ok", "rate_limited"]);
      const n = await adminQuery(`select count(*)::int as n from public.waitlist_sms_reconsent_attempts where studio_id = $1`, [C.studioId]);
      expect(n.rows[0].n).toBe(30);
    } finally {
      await adminQuery(`delete from public.new_client_waitlist_entries where id = any($1::uuid[])`, [[seed, e1, e2]]);
    }
  });
  it("per number: at 4 codes today, two requests from DIFFERENT studios for the same number let exactly one through", async () => {
    const D = await seedStudio("hon93-reconsent-race-d");
    const E = await seedStudio("hon93-reconsent-race-e");
    const p = randomPhone();
    const seed = await committedEntry(D, p);
    const eD = await committedEntry(D, p);
    const eE = await committedEntry(E, p);
    try {
      await adminTx((q) => keyword(q, K1, STUDIO_SENDER, p, "stop"));
      await seedAttempts(D, seed, 4, p);
      const results = await race({ studio: D, entryId: eD, phone: p }, { studio: E, entryId: eE, phone: p });
      expect(results.sort()).toEqual(["ok", "rate_limited"]);
    } finally {
      await adminQuery(`delete from public.new_client_waitlist_entries where id = any($1::uuid[])`, [[seed, eD, eE]]);
    }
  });
});
describe("owner decision, 7 Dec: written re-consent names the studio AND the sending number, with an audit record", () => {
  it("the record stores the studio's approved sending number (read by SQL, not the caller) beside the exact wording", async () => {
    await rolledBack(async (q) => {
      const e = await entry(q, A);
      const at = await keyword(q, K1, STUDIO_SENDER, PHONE, "stop");
      await stampEntry(q, e, at, "twilio_stop");
      await reconsent(q, A, e);
      const row = (await q(`select studio_id, sender_e164, wording_text from public.waitlist_sms_reconsent_events where entry_id = $1`, [e])).rows[0];
      expect(row).toMatchObject({ studio_id: A.studioId, sender_e164: OWN_SENDER.A, wording_text: wordingFor(OWN_SENDER.A) });
    });
  });
  it("owner decision, 7 Dec: wording that shows the number as (NNN) NNN-NNNN, as the page does, is the studio's number", async () => {
    await rolledBack(async (q) => {
      const e = await entry(q, A);
      const n = nonce();
      expect(await begin(q, A, e, n)).toBe("ok");
      const shown = `(${OWN_SENDER.A.slice(2, 5)}) ${OWN_SENDER.A.slice(5, 8)}-${OWN_SENDER.A.slice(8)}`;
      expect(await record(q, A, e, n, K1, PHONE, `Yes, Studio may text me from ${shown} about its waitlist. (test wording)`)).toBe("recorded");
    });
  });
  it("wording that does not show the studio's current sending number records nothing (sender_changed)", async () => {
    await rolledBack(async (q) => {
      const e = await entry(q, A);
      const at = await keyword(q, K1, STUDIO_SENDER, PHONE, "stop");
      await stampEntry(q, e, at, "twilio_stop");
      const n = nonce();
      expect(await begin(q, A, e, n)).toBe("ok");
      expect(await record(q, A, e, n, K1, PHONE, wordingFor(OWN_SENDER.B))).toBe("sender_changed");
      expect(await record(q, A, e, n, K1, PHONE, "Yes, Studio may text me about its waitlist.")).toBe("sender_changed");
      expect(Number((await q(`select count(*)::int as n from public.waitlist_sms_reconsent_events where entry_id = $1`, [e])).rows[0].n)).toBe(0);
    });
  });
  it("a studio with no approved sending number cannot record an agreement (no_sender)", async () => {
    await rolledBack(async (q) => {
      const e = await entry(q, A);
      const at = await keyword(q, K1, STUDIO_SENDER, PHONE, "stop");
      await stampEntry(q, e, at, "twilio_stop");
      const n = nonce();
      expect(await begin(q, A, e, n)).toBe("ok");
      await q(`update public.studio_sms_sender_campaign_bindings set campaign_status = 'failed', verified_at = null where studio_id = $1`, [A.studioId]);
      expect(await record(q, A, e, n)).toBe("no_sender");
      expect(Number((await q(`select count(*)::int as n from public.waitlist_sms_reconsent_events where entry_id = $1`, [e])).rows[0].n)).toBe(0);
    });
  });
  it("the table refuses a row without a sending number", async () => {
    await rolledBack(async (q) => {
      const e = await entry(q, A);
      await q(`set local session_replication_role = replica`);
      await expect(
        q(
          `insert into public.waitlist_sms_reconsent_events (studio_id, entry_id, nonce_hash, phone_hash, hash_key_id, wording_text, wording_version, ledger_watermark)
           values ($1, $2, $3::bytea, $3::bytea, 'k1', 'w', 'v', 0)`,
          [A.studioId, e, `\\x${randomBytes(32).toString("hex")}`],
        ),
      ).rejects.toMatchObject({ code: "23502" });
    });
  });
});
