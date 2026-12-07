import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import { Client } from "pg";
import { adminQuery, adminTx, asRole, closePool, resolveLocalDbUrl, seedStudio, type SeededStudio, type UserQuery } from "./helpers/harness";
import { registerStudioSenderNumbers } from "./helpers/sms-studio-sender-numbers";
import { ledgerPhoneArgs } from "@/lib/sms/phone-hash";
import { SMS_HASH_TEST_KEY_1, SMS_HASH_TEST_KEY_2 } from "@/tests/stubs/sms-hash-test-env";

// HON-93 / 0428 -- waitlist text re-consent after a STOP (Privacy addendum D.3), against a migrated database. SYNTHETIC numbers and keys.
// Every case runs in a transaction that is ROLLED BACK: the ledgers are append-only and the keyring check is global.
//
//   LIFT 1  only a ledger STOP to a STUDIO's own number can be lifted; never an unknown-sender STOP, a practitioner withdrawal or an
//           unexplained stamp
//   LIFT 2  a verified re-consent lifts that studio's waitlist texts for that entry only; the row stamps it outranks are named
//   LIFT 3  ordered by ledger sequence: a STOP between the code and the approval refuses it; a STOP after the approval blocks again
//   LIFT 4  single use per link; a changed number kills the lift and the record
//   LIFT 5  the code request: paused studio, limits
//   LIFT 6  the appointment verdict never sees a re-consent
//   PROOF 1-3 (keyed hash, as 0423's): rotation keeps a re-consent effective; a missing or unlisted key means no lift and loses no row;
//           a retired key's rows count again when the key is back in the ring
//   STORE   append-only, erased with the entry, private

const STUDIO_SENDER = "+15555550601";
const SHARED = "+15555550699"; // no studio_sms_senders row: Hone's shared number
const PHONE = "+16045550611";
const K1 = { SMS_PHONE_HASH_KEYS: JSON.stringify({ k1: SMS_HASH_TEST_KEY_1 }), SMS_PHONE_HASH_ACTIVE_KEY: "k1" };
const ROTATED = { SMS_PHONE_HASH_KEYS: JSON.stringify({ k1: SMS_HASH_TEST_KEY_1, k2: SMS_HASH_TEST_KEY_2 }), SMS_PHONE_HASH_ACTIVE_KEY: "k2" };
const K2_ONLY = { SMS_PHONE_HASH_KEYS: JSON.stringify({ k2: SMS_HASH_TEST_KEY_2 }), SMS_PHONE_HASH_ACTIVE_KEY: "k2" };
// Sam, 7 Dec 2026: each studio has its own APPROVED sending number, and the agreement's wording names it.
const OWN_SENDER: Record<"A" | "B", string> = { A: "+15555550602", B: "+15555550603" };
const wordingFor = (sender: string) => `Yes, Studio may text me from ${sender} about its waitlist. (test wording)`;
const VERSION = "waitlist_sms_reconsent_v2";
const ownSender = (studio: SeededStudio) => (studio === A ? OWN_SENDER.A : OWN_SENDER.B);

/** An ACTIVE sender with a VERIFIED campaign binding: 0427 resolve_approved_studio_sms_sender returns it. */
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
  // A START that lifts a standing STOP answers 'restored' (0410); a STOP, or a START with nothing to lift, answers 'recorded'.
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

type State = { liftable: boolean; lifted: boolean; cleared_row_ids: string[]; paused: boolean; nonce_used: boolean };
/** As lib/sms/waitlist-reconsent-store.ts calls it: hashes of the entry's number AS STORED (PHONE unless the case changed it). */
async function state(q: UserQuery, studio: SeededStudio, entryId: string, env: Env = K1, n: Buffer | null = null, phone = PHONE): Promise<State> {
  const a = hashArgs(env, phone);
  return (
    await q(`select public.waitlist_sms_reconsent_state($1, $2, $3::jsonb, $4::text[], $5::bytea) as s`, [
      studio.studioId, entryId, JSON.stringify(a.p_phone_hashes), a.p_key_ids, n,
    ])
  ).rows[0].s as State;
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
async function reconsent(q: UserQuery, studio: SeededStudio, entryId: string, env: Env = K1) {
  const n = nonce();
  expect(await begin(q, studio, entryId, n, env)).toBe("ok");
  expect(await record(q, studio, entryId, n, env)).toBe("recorded");
  return n;
}

let A: SeededStudio, B: SeededStudio;

beforeAll(async () => {
  await registerStudioSenderNumbers("reconsent-0428", [STUDIO_SENDER]);
  A = await seedStudio("hon93-reconsent-a");
  B = await seedStudio("hon93-reconsent-b");
  await seedApprovedSender(A, OWN_SENDER.A);
  await seedApprovedSender(B, OWN_SENDER.B);
});

afterAll(async () => {
  await closePool();
});

describe("LIFT 1: which STOP can be lifted", () => {
  it("a ledger STOP to a studio's own number, with its explained row stamp, is liftable", async () => {
    await rolledBack(async (q) => {
      const e = await entry(q, A);
      const at = await keyword(q, K1, STUDIO_SENDER, PHONE, "stop");
      await stampEntry(q, e, at, "twilio_stop");
      expect(await state(q, A, e)).toMatchObject({ liftable: true, lifted: false, cleared_row_ids: [] });
    });
  });

  it("an unknown-sender STOP (Hone's shared number) is never liftable", async () => {
    await rolledBack(async (q) => {
      const e = await entry(q, A);
      await keyword(q, K1, STUDIO_SENDER, PHONE, "stop");
      await keyword(q, K1, SHARED, PHONE, "stop");
      expect((await state(q, A, e)).liftable).toBe(false);
      expect(await begin(q, A, e, nonce())).toBe("not_liftable");
    });
  });

  it("a practitioner's withdrawal on ANY row with the number is never liftable", async () => {
    await rolledBack(async (q) => {
      const e = await entry(q, A);
      const other = await entry(q, B);
      await keyword(q, K1, STUDIO_SENDER, PHONE, "stop");
      await stampEntry(q, other, new Date(), "practitioner");
      expect((await state(q, A, e)).liftable).toBe(false);
    });
  });

  it("a Twilio-STOP stamp no studio-sender ledger STOP explains (a legacy STOP) is never liftable", async () => {
    await rolledBack(async (q) => {
      const e = await entry(q, A);
      await stampEntry(q, e, new Date(Date.now() - 86_400_000), "twilio_stop");
      expect((await state(q, A, e)).liftable).toBe(false);
    });
  });

  it("nothing to lift, or no earlier Yes on the entry: not liftable", async () => {
    await rolledBack(async (q) => {
      expect((await state(q, A, await entry(q, A))).liftable).toBe(false);
      const noYes = await entry(q, A, PHONE, false);
      await keyword(q, K1, STUDIO_SENDER, PHONE, "stop");
      expect((await state(q, A, noYes)).liftable).toBe(false);
    });
  });
});

describe("LIFT 2: one studio, one entry", () => {
  it("lifts this studio's waitlist texts for this entry and names the row stamps it outranks; another studio stays blocked", async () => {
    await rolledBack(async (q) => {
      const e = await entry(q, A);
      const other = await entry(q, B);
      const at = await keyword(q, K1, STUDIO_SENDER, PHONE, "stop");
      await stampEntry(q, e, at, "twilio_stop");
      await stampEntry(q, other, at, "twilio_stop");
      await reconsent(q, A, e);
      const s = await state(q, A, e);
      expect(s).toMatchObject({ liftable: true, lifted: true });
      expect([...s.cleared_row_ids].sort()).toEqual([e, other].sort());
      expect(await state(q, B, other)).toMatchObject({ lifted: false, cleared_row_ids: [] });
    });
  });

  it("START alone never lifts it", async () => {
    await rolledBack(async (q) => {
      const e = await entry(q, A);
      await keyword(q, K1, STUDIO_SENDER, PHONE, "stop");
      await keyword(q, K1, STUDIO_SENDER, PHONE, "start");
      expect((await state(q, A, e)).liftable).toBe(true); // the START is in the ledger; only a verified re-consent lifts
      expect((await state(q, A, e)).lifted).toBe(false);
    });
  });
});

describe("LIFT 3: ordered by ledger sequence", () => {
  it("a STOP between the code request and the approval refuses the approval", async () => {
    await rolledBack(async (q) => {
      const e = await entry(q, A);
      await keyword(q, K1, STUDIO_SENDER, PHONE, "stop");
      const n = nonce();
      expect(await begin(q, A, e, n)).toBe("ok");
      await keyword(q, K1, STUDIO_SENDER, PHONE, "stop");
      expect(await record(q, A, e, n)).toBe("stopped_since");
      expect((await state(q, A, e)).lifted).toBe(false);
    });
  });

  it("a STOP after the approval blocks again, and an old link cannot be reused to undo it", async () => {
    await rolledBack(async (q) => {
      const e = await entry(q, A);
      await keyword(q, K1, STUDIO_SENDER, PHONE, "stop");
      const n = await reconsent(q, A, e);
      expect((await state(q, A, e)).lifted).toBe(true);
      await keyword(q, K1, STUDIO_SENDER, PHONE, "stop");
      expect((await state(q, A, e)).lifted).toBe(false);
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

describe("LIFT 4: single use, and the number", () => {
  it("an approved link is single use", async () => {
    await rolledBack(async (q) => {
      const e = await entry(q, A);
      await keyword(q, K1, STUDIO_SENDER, PHONE, "stop");
      const n = await reconsent(q, A, e);
      expect(await record(q, A, e, n)).toBe("used");
      expect((await state(q, A, e, K1, n)).nonce_used).toBe(true);
    });
  });

  it("a number changed since the code records nothing, and a changed number ends the lift", async () => {
    await rolledBack(async (q) => {
      const e = await entry(q, A);
      await keyword(q, K1, STUDIO_SENDER, PHONE, "stop");
      const n = nonce();
      expect(await begin(q, A, e, n)).toBe("ok");
      await q(`set local session_replication_role = replica`);
      await q(`update public.new_client_waitlist_entries set phone = '+16045550699' where id = $1`, [e]);
      await q(`set local session_replication_role = origin`);
      expect(await record(q, A, e, n)).toBe("number_changed");

      const e2 = await entry(q, A);
      await reconsent(q, A, e2);
      expect((await state(q, A, e2)).lifted).toBe(true);
      await q(`set local session_replication_role = replica`);
      await q(`update public.new_client_waitlist_entries set phone = '+16045550698' where id = $1`, [e2]);
      await q(`set local session_replication_role = origin`);
      // The store reads the entry's number as stored and hashes THAT: the re-consent was for the old number, so nothing is lifted.
      expect((await state(q, A, e2, K1, null, "+16045550698")).lifted).toBe(false);
    });
  });

  it("an approval with no code request on this link records nothing", async () => {
    await rolledBack(async (q) => {
      const e = await entry(q, A);
      await keyword(q, K1, STUDIO_SENDER, PHONE, "stop");
      expect(await begin(q, A, e, nonce())).toBe("ok");
      expect(await record(q, A, e, nonce())).toBe("no_attempt");
    });
  });
});

describe("LIFT 5: the code request", () => {
  it("a paused studio sends no code", async () => {
    await rolledBack(async (q) => {
      const e = await entry(q, A);
      await keyword(q, K1, STUDIO_SENDER, PHONE, "stop");
      await q(`select public.set_studio_sms_pause($1, true, 'ops-handle', 'test pause')`, [A.studioId]);
      expect(await begin(q, A, e, nonce())).toBe("paused");
    });
  });

  it("three codes per link a day, five per number a day", async () => {
    await rolledBack(async (q) => {
      const e = await entry(q, A);
      await keyword(q, K1, STUDIO_SENDER, PHONE, "stop");
      const n = nonce();
      for (let i = 0; i < 3; i++) expect(await begin(q, A, e, n)).toBe("ok");
      expect(await begin(q, A, e, n)).toBe("rate_limited");
      expect(await begin(q, A, e, nonce())).toBe("ok");
      expect(await begin(q, A, e, nonce())).toBe("ok");
      expect(await begin(q, A, e, nonce())).toBe("rate_limited");
    });
  });

  it("an already lifted entry sends no code", async () => {
    await rolledBack(async (q) => {
      const e = await entry(q, A);
      await keyword(q, K1, STUDIO_SENDER, PHONE, "stop");
      await reconsent(q, A, e);
      expect(await begin(q, A, e, nonce())).toBe("already_on");
    });
  });
});

describe("LIFT 6: appointment texts are untouched", () => {
  it("sms_send_permission_facts reads the same before and after a re-consent, and no consent row is written", async () => {
    await rolledBack(async (q) => {
      const e = await entry(q, A);
      await keyword(q, K1, STUDIO_SENDER, PHONE, "stop");
      const a = hashArgs(K1, PHONE);
      const facts = async () =>
        (
          await q(`select public.sms_send_permission_facts($1, $2, null, $3::jsonb, $4::text[]) as f`, [
            A.studioId, PHONE, JSON.stringify(a.p_phone_hashes), a.p_key_ids,
          ])
        ).rows[0].f;
      const consents = async () => Number((await q(`select count(*)::int as n from public.sms_consent_events`)).rows[0].n);
      const before = [await facts(), await consents()];
      await reconsent(q, A, e);
      expect([await facts(), await consents()]).toEqual(before);
    });
  });
});

describe("PROOF 1-3: keyed hash", () => {
  it("PROOF 1: a key rotation keeps an existing re-consent effective", async () => {
    await rolledBack(async (q) => {
      const e = await entry(q, A);
      await keyword(q, K1, STUDIO_SENDER, PHONE, "stop");
      await reconsent(q, A, e, K1);
      expect((await state(q, A, e, ROTATED)).lifted).toBe(true);
    });
  });

  it("PROOF 2: a missing or unlisted key means no lift, and the row is not lost", async () => {
    await rolledBack(async (q) => {
      const e = await entry(q, A);
      await keyword(q, K1, STUDIO_SENDER, PHONE, "stop");
      await reconsent(q, A, e, K1);
      expect((await state(q, A, e, K2_ONLY)).lifted).toBe(false);
      expect(Number((await q(`select count(*)::int as n from public.waitlist_sms_reconsent_events where entry_id = $1`, [e])).rows[0].n)).toBe(1);
    });
  });

  it("PROOF 3: a retired key's re-consent counts again once the key is back in the ring", async () => {
    await rolledBack(async (q) => {
      const e = await entry(q, A);
      await keyword(q, K1, STUDIO_SENDER, PHONE, "stop");
      await reconsent(q, A, e, K1);
      expect((await state(q, A, e, K2_ONLY)).lifted).toBe(false);
      expect((await state(q, A, e, K1)).lifted).toBe(true);
    });
  });

  it("stores no number: the rows hold a 32-byte hash and a key id", async () => {
    await rolledBack(async (q) => {
      const e = await entry(q, A);
      await keyword(q, K1, STUDIO_SENDER, PHONE, "stop");
      await reconsent(q, A, e);
      const row = (await q(`select to_jsonb(r) as r from public.waitlist_sms_reconsent_events r where entry_id = $1`, [e])).rows[0].r;
      expect(JSON.stringify(row)).not.toContain(PHONE.slice(2));
      expect(row).toMatchObject({ hash_key_id: "k1", wording_text: wordingFor(OWN_SENDER.A), wording_version: VERSION, sender_e164: OWN_SENDER.A, verification_method: "sms_otp" });
    });
  });
});

describe("STORE: append-only, erased with the entry, private", () => {
  it("refuses update and delete, and deleting the entry deletes its rows", async () => {
    await rolledBack(async (q) => {
      const e = await entry(q, A);
      await keyword(q, K1, STUDIO_SENDER, PHONE, "stop");
      await reconsent(q, A, e);
      await expect(q(`update public.waitlist_sms_reconsent_events set wording_version = 'x' where entry_id = $1`, [e])).rejects.toMatchObject({ code: "23514" });
    });
    await rolledBack(async (q) => {
      const e = await entry(q, A);
      await keyword(q, K1, STUDIO_SENDER, PHONE, "stop");
      await reconsent(q, A, e);
      await expect(q(`delete from public.waitlist_sms_reconsent_attempts where entry_id = $1`, [e])).rejects.toMatchObject({ code: "23514" });
    });
    await rolledBack(async (q) => {
      const e = await entry(q, A);
      await keyword(q, K1, STUDIO_SENDER, PHONE, "stop");
      await reconsent(q, A, e);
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
      await expect(
        asRole(role, (q) => q(`select public.waitlist_sms_reconsent_state($1, $2, '[]'::jsonb, array['k1'], null)`, [A.studioId, randomUUID()])),
      ).rejects.toMatchObject({ code: "42501" });
    }
    const s = await asRole("service_role", (q) =>
      q(`select public.waitlist_sms_reconsent_state($1, $2, '[]'::jsonb, array['k1'], null) as s`, [A.studioId, randomUUID()]),
    );
    expect(s.rows[0].s).toMatchObject({ liftable: false, lifted: false });
  });
});

// Privacy addendum F.3. begin_waitlist_sms_reconsent takes a SHARE lock on sms_keyword_events so that no STOP can commit BELOW the
// watermark it reads. The cost is that an inbound STOP arriving during that one statement WAITS for it. This proves the wait is real,
// short (it ends when the begin's transaction ends) and that the STOP then commits, above the watermark, so it blocks the record.
// COMMITTED data on two connections (a rolled-back transaction cannot show a second session waiting); a fresh random number and a
// fresh entry, deleted afterwards. The ledger row stays (append-only); its number is synthetic and unique to this run.
describe("CONCURRENCY: a STOP during the code request waits briefly, then commits and blocks the record", () => {
  it("the STOP waits on the SHARE lock only while the begin is open, then records above the watermark", async () => {
    const phone = `+1604555${String(Math.floor(Math.random() * 10000)).padStart(4, "0")}`;
    const e = await adminTx((q) => entry(q, A, phone));
    const holder = new Client({ connectionString: resolveLocalDbUrl() });
    const stopper = new Client({ connectionString: resolveLocalDbUrl() });
    await holder.connect();
    await stopper.connect();
    try {
      // An earlier STOP to the studio's own sender, so the entry is liftable.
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

      // The inbound STOP, as the webhook records it, on its own connection.
      const started = Date.now();
      const stop = stopper.query(`select public.record_sms_keyword($1, $2, 'stop', $3, $4::jsonb, $5, $6::text[]) as r`, [
        STUDIO_SENDER, phone, `SM${randomUUID().replace(/-/g, "")}`, JSON.stringify(a.p_phone_hashes), a.p_active_key_id, a.p_key_ids,
      ]);
      // It is genuinely waiting on a lock while the begin's transaction is open.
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
      // The wait is bounded by how long the begin stayed open (here, the polling above), never by a timeout.
      expect(waited).toBeLessThan(held - started + 2000);

      // It committed ABOVE the watermark, so the record refuses: the STOP that arrived mid-flow wins.
      expect(await adminTx((q) => record(q, A, e, n, K1, phone))).toBe("stopped_since");
    } finally {
      await holder.query("rollback").catch(() => undefined);
      await holder.end();
      await stopper.end();
      await adminQuery(`delete from public.new_client_waitlist_entries where id = $1`, [e]);
    }
  });
});

// Codex P2 4818889047: the studio and number limits are SHARED across entries, so two code requests for DIFFERENT entries (no common
// entry lock) both counted 29 and both inserted. COMMITTED data on two connections: one request holds its transaction open while the
// other starts, then the first commits; exactly one of the two may pass. Fresh studios and random numbers; entries deleted afterwards
// (their attempt rows go with them).
describe("CONCURRENCY: the shared limits hold under two concurrent code requests", () => {
  const randomPhone = () => `+1604556${String(Math.floor(Math.random() * 10000)).padStart(4, "0")}`;
  async function committedEntry(studio: SeededStudio, phone: string) {
    return adminTx((q) => entry(q, studio, phone));
  }
  /** `count` committed attempts for this studio and entry, each under its own link, under `phone`'s hash (or a random one). */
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
  /** Two begins on two connections: the first holds its transaction open while the second is issued, then commits. */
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
      await new Promise((r) => setTimeout(r, 300)); // the second request is in flight while the first is still open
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

describe("Sam 7 Dec: written re-consent names the studio AND the sending number, with an audit record", () => {
  it("the record stores the studio's approved sending number (read by SQL, not the caller) beside the exact wording", async () => {
    await rolledBack(async (q) => {
      const e = await entry(q, A);
      const at = await keyword(q, K1, STUDIO_SENDER, PHONE, "stop");
      await stampEntry(q, e, at, "twilio_stop");
      await reconsent(q, A, e);
      const row = (await q(`select studio_id, sender_e164, wording_text from public.waitlist_sms_reconsent_events where entry_id = $1`, [e])).rows[0];
      expect(row).toMatchObject({ studio_id: A.studioId, sender_e164: OWN_SENDER.A, wording_text: wordingFor(OWN_SENDER.A) });
      expect(await state(q, A, e)).toMatchObject({ lifted: true });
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

  it("the lift holds only while the studio sends from the number the agreement names", async () => {
    await rolledBack(async (q) => {
      const e = await entry(q, A);
      const at = await keyword(q, K1, STUDIO_SENDER, PHONE, "stop");
      await stampEntry(q, e, at, "twilio_stop");
      await reconsent(q, A, e);
      expect(await state(q, A, e)).toMatchObject({ lifted: true });
      // The studio loses its approved number: nothing is in effect.
      await q(`update public.studio_sms_sender_campaign_bindings set campaign_status = 'failed', verified_at = null where studio_id = $1`, [A.studioId]);
      expect(await state(q, A, e)).toMatchObject({ lifted: false });
    });
    await rolledBack(async (q) => {
      const e = await entry(q, A);
      const at = await keyword(q, K1, STUDIO_SENDER, PHONE, "stop");
      await stampEntry(q, e, at, "twilio_stop");
      await reconsent(q, A, e);
      // An agreement that named another number (as if the studio had changed numbers since) is not in effect for this one.
      await q(`set local session_replication_role = replica`);
      await q(`update public.waitlist_sms_reconsent_events set sender_e164 = $2 where entry_id = $1`, [e, OWN_SENDER.B]);
      await q(`set local session_replication_role = origin`);
      expect(await state(q, A, e)).toMatchObject({ lifted: false });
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
