import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminQuery, asRole, closePool, seedStudio, type SeededStudio, type UserQuery } from "./helpers/harness";
import { inRolledBackTx } from "./helpers/deploy-first";
import { makeNumberAllocator } from "./helpers/sms-numbers";

const UP = readFileSync("supabase/migrations/0650_studio_sms_sender_account.sql", "utf8");
const DOWN = readFileSync("supabase/rollbacks/0650_studio_sms_sender_account.down.sql", "utf8");
const LIMITS_DOWN = readFileSync("supabase/rollbacks/0660_studio_texting_limits.down.sql", "utf8");
const inner = (sql: string) => sql.replace(/^begin;$/m, "").replace(/^commit;$/m, "");
const numberFor = makeNumberAllocator();
const newSid = () => `AC${randomBytes(16).toString("hex")}`;

const run: UserQuery = (sql, params) => adminQuery(sql, params) as never;
const one = async <T,>(sql: string, params: unknown[], q: UserQuery = run) => (await q(sql, params)).rows[0] as T;
const verify = async (s: SeededStudio, country: "CA" | "US", name: string) => {
  const set = await adminQuery(`select * from public.set_studio_payment_jurisdiction($1,$5,$6,$2,$3,false,$4)`, [
    s.studioId, "fixture:db-harness", "Synthetic verified onboarding pair", `fixture:${name}`, country, country === "US" ? "usd" : "cad",
  ]);
  expect(set.rows[0]?.out_result).toBe("initialized");
};
const studioIn = async (name: string, country: "CA" | "US" | null) => {
  const s = await seedStudio(name, { verifiedPaymentJurisdiction: false });
  if (country) await verify(s, country, name);
  return s;
};
type Begun = { result: string; reference: string | null; account_sid: string | null };
const begin = (s: SeededStudio, lease: string, q: UserQuery = run) => one<Begun>(`select * from public.begin_studio_twilio_account($1, $2)`, [s.studioId, lease], q);
const save = async (s: SeededStudio, lease: string, sid: string, q: UserQuery = run) =>
  (await one<{ r: string }>(`select public.save_studio_twilio_account($1, $2, $3) as r`, [s.studioId, lease, sid], q)).r;
const setState = async (s: SeededStudio, state: string, q: UserQuery = run) => (await one<{ r: string }>(`select public.set_studio_twilio_account_state($1, $2) as r`, [s.studioId, state], q)).r;
const withAccount = async (s: SeededStudio) => {
  const lease = randomUUID();
  const sid = newSid();
  expect((await begin(s, lease)).result).toBe("make");
  expect(await save(s, lease, sid)).toBe("saved");
  return sid;
};
const claim = async (s: SeededStudio, country: string, q: UserQuery = run) =>
  (await one<{ result: string }>(`select result from public.claim_studio_sms_provisioning($1, $2, $3, null, $4)`, [s.studioId, s.userId, country, numberFor(s.studioId, "A")], q)).result;
const owned = (s: SeededStudio, q: UserQuery = run) =>
  one<Record<string, string | null>>(`select account_owner as owner, account_sid as sid, account_country as country from public.studio_sms_senders where studio_id = $1`, [s.studioId], q);
const lease = (s: SeededStudio) =>
  one<{ key: string; gen: number }>(`select provisioning_claim_key as key, provisioning_lease_generation as gen from public.studio_sms_senders where studio_id = $1`, [s.studioId]);
const buy = (s: SeededStudio) =>
  adminQuery(`update public.studio_sms_senders set phone_number_sid = $2, phone_number = claimed_phone_number where studio_id = $1`, [s.studioId, `PN${randomBytes(16).toString("hex")}`]);
const stopClaim = async (s: SeededStudio) => {
  const { key, gen } = await lease(s);
  expect(await one(`select public.fail_studio_sms_provisioning($1, $2, $3, 'provider_unavailable') as r`, [s.studioId, key, gen])).toEqual({ r: "failed" });
};
const withoutGuard = async (work: () => Promise<unknown>) => {
  await adminQuery("alter table public.studio_sms_senders disable trigger studio_sms_senders_account_guard");
  try {
    await work();
  } finally {
    await adminQuery("alter table public.studio_sms_senders enable trigger studio_sms_senders_account_guard");
  }
};
const NOBODY = { owner: null, sid: null, country: null };

let CA: SeededStudio;
let US: SeededStudio;
let caSid: string;
let usSid: string;
beforeAll(async () => {
  [CA, US] = [await studioIn("owner-ca", "CA"), await studioIn("owner-us", "US")];
  [caSid, usSid] = [await withAccount(CA), await withAccount(US)];
  expect([await claim(CA, "US"), await claim(US, "US")]).toEqual(["claimed", "claimed"]);
});
afterAll(async () => { await closePool(); });

describe("0650: the owning account is written by the database when the sender is made", () => {
  it("a new studio of either country is Hone's, in its own subaccount, with its verified country beside it", async () => {
    expect(await owned(CA)).toEqual({ owner: "hone", sid: caSid, country: "CA" });
    expect(await owned(US)).toEqual({ owner: "hone", sid: usSid, country: "US" });
    expect(caSid).not.toBe(usSid);
  });
  const NO_ACCOUNT = /only for a studio with an active Twilio subaccount/;
  it("without a subaccount no set-up begins, so the application before 0650 cannot buy a number nobody would own; afterwards it does", async () => {
    const late = await studioIn("owner-late", "CA");
    await expect(claim(late, "CA")).rejects.toThrow(NO_ACCOUNT);
    expect(await owned(late)).toBeUndefined();
    const sid = await withAccount(late);
    expect(await claim(late, "CA")).toBe("claimed");
    expect(await owned(late)).toEqual({ owner: "hone", sid, country: "CA" });
  });
  it("a claim of the time before 0650 gets its owner when it is taken up again, and not without an account", async () => {
    const early = await studioIn("owner-early", "CA");
    await withoutGuard(() => claim(early, "CA"));
    await stopClaim(early);
    await expect(claim(early, "CA")).rejects.toThrow(NO_ACCOUNT);
    expect(await owned(early)).toEqual(NOBODY);
    const sid = await withAccount(early);
    expect(await claim(early, "CA")).toBe("claimed");
    expect(await owned(early)).toEqual({ owner: "hone", sid, country: "CA" });
  });
  it("a row that already has a number keeps an unknown owner at the next claim, because nobody knows who bought it", async () => {
    const bought = await studioIn("owner-bought", "US");
    await withoutGuard(() => claim(bought, "US"));
    await buy(bought);
    await stopClaim(bought);
    await withAccount(bought);
    expect(await claim(bought, "US")).toBe("claimed");
    expect(await owned(bought)).toEqual(NOBODY);
  });
  it.each(["suspended", "closed"])("a %s subaccount begins no set-up", async (state) => {
    const stopped = await studioIn(`owner-${state}`, "US");
    await withAccount(stopped);
    expect(await setState(stopped, state)).toBe(state);
    await expect(claim(stopped, "US")).rejects.toThrow(NO_ACCOUNT);
  });
  it("never changes afterwards, and nobody else can write it", async () => {
    for (const change of ["account_owner = 'legacy'", "account_owner = null, account_sid = null, account_country = null", `account_sid = '${newSid()}'`, "account_country = 'CA'"]) {
      await expect(adminQuery(`update public.studio_sms_senders set ${change} where studio_id = $1`, [US.studioId])).rejects.toThrow(/write-once|violates check/);
    }
    const empty = await studioIn("owner-empty", "US");
    await withoutGuard(() => claim(empty, "US"));
    await expect(adminQuery(`update public.studio_sms_senders set account_owner = 'legacy' where studio_id = $1`, [empty.studioId])).rejects.toThrow(/written by the database only/);
    expect(await owned(US)).toEqual({ owner: "hone", sid: usSid, country: "US" });
  });
  it("no API role reads or writes the columns or the table, and the application cannot suspend or close an account", async () => {
    for (const role of ["anon", "authenticated", "service_role"] as const) {
      for (const sql of [
        "select account_owner from public.studio_sms_senders",
        "update public.studio_sms_senders set account_owner = 'legacy'",
        "select * from public.studio_twilio_accounts",
        "delete from public.studio_twilio_accounts",
        "select public.set_studio_twilio_account_state(null, 'closed')",
      ]) await expect(asRole(role, (q) => q(sql)), `${role}: ${sql}`).rejects.toThrow(/permission denied/);
    }
    for (const role of ["anon", "authenticated"] as const) {
      for (const call of ["begin_studio_twilio_account(null, null)", "save_studio_twilio_account(null, null, null)", "studio_twilio_account(null, null)", "studio_sms_sender_account(null, null)", "note_unchecked_twilio_inbound(null)", "claim_twilio_inbound_check()", "finish_twilio_inbound_check(null, null)", "unrecorded_twilio_messages(null)"]) {
        await expect(asRole(role, (q) => q(`select * from public.${call}`)), `${role}: ${call}`).rejects.toThrow(/permission denied/);
      }
    }
  });
});

describe("0650: a studio's subaccount is made once", () => {
  it("one worker makes it, a second one waits, and a repeated save says the same again", async () => {
    const s = await studioIn("made-once", "CA");
    const [first, second, sid] = [randomUUID(), randomUUID(), newSid()];
    const begun = await begin(s, first);
    expect(begun).toEqual({ result: "make", reference: expect.stringMatching(/^hone-[0-9a-f-]{36}$/), account_sid: null });
    expect(await begin(s, second)).toEqual({ result: "busy", reference: null, account_sid: null });
    expect(await save(s, second, sid)).toBe("lease_lost");
    expect([await save(s, first, sid), await save(s, first, sid)]).toEqual(["saved", "saved"]);
    expect(await save(s, first, newSid())).toBe("conflict");
    expect(await begin(s, second)).toEqual({ result: "active", reference: begun.reference, account_sid: sid });
  });
  it("after a crash the next worker gets the same reference, so the one already made is found by it", async () => {
    const s = await studioIn("made-crash", "US");
    const [crashed, next] = [randomUUID(), randomUUID()];
    const { reference } = await begin(s, crashed);
    await adminQuery(`update public.studio_twilio_accounts set lease_expires_at = clock_timestamp() - interval '1 second' where studio_id = $1`, [s.studioId]);
    expect(await begin(s, next)).toEqual({ result: "make", reference, account_sid: null });
    expect(await save(s, crashed, newSid())).toBe("lease_lost");
  });
  it("a subaccount that belongs to another studio is refused, and so is one of no known shape", async () => {
    const s = await studioIn("made-other", "US");
    const token = randomUUID();
    await begin(s, token);
    expect([await save(s, token, usSid), await save(s, token, "AC1")]).toEqual(["conflict", "invalid_input"]);
  });
  it("a studio without a verified country gets none", async () => {
    expect((await begin(await studioIn("made-nowhere", null), randomUUID())).result).toBe("no_country");
  });
  it("closing waits until the number is given back, and a closed one never opens again", async () => {
    expect(await setState(US, "closed")).toBe("release_the_number_first");
    const s = await studioIn("made-closed", "CA");
    await withAccount(s);
    expect([await setState(s, "suspended"), await setState(s, "active"), await setState(s, "closed"), await setState(s, "active")]).toEqual(["suspended", "active", "closed", "already_closed"]);
    expect((await begin(s, randomUUID())).result).toBe("closed");
  });
  it("the row stays when the studio is deleted, because the subaccount still exists at Twilio", async () => {
    await inRolledBackTx(async (q) => {
      const row = await one<{ id: string }>(`insert into public.studios (name, slug, owner_email) values ('Gone', $1, 'gone@example.test') returning id`, [`gone-${randomUUID()}`], q);
      const sid = newSid();
      await q(`insert into public.studio_twilio_accounts (studio_id, account_sid, state) values ($1, $2, 'active')`, [row.id, sid]);
      await q(`delete from public.studios where id = $1`, [row.id]);
      expect(await one(`select studio_id, state from public.studio_twilio_accounts where account_sid = $1`, [sid], q)).toEqual({ studio_id: null, state: "active" });
    });
  });
});

describe("0650: what the application reads", () => {
  it("a sender's owner, subaccount, country and the subaccount's state, by studio and by number", async () => {
    const mine = { studio_id: US.studioId, account_owner: "hone", account_sid: usSid, account_country: "US", account_state: "active" };
    expect((await adminQuery(`select * from public.studio_sms_sender_account($1, null)`, [US.studioId])).rows).toEqual([mine]);
    expect((await adminQuery(`select * from public.studio_sms_sender_account(null, '+12225550100')`)).rows).toEqual([]);
    expect((await adminQuery(`select * from public.studio_sms_sender_account(null, null)`)).rows).toEqual([]);
  });
  it("a subaccount by its id, and nothing for one Hone never made", async () => {
    expect((await adminQuery(`select * from public.studio_twilio_account(null, $1)`, [caSid])).rows).toEqual([{ studio_id: CA.studioId, account_sid: caSid, state: "active" }]);
    expect((await adminQuery(`select * from public.studio_twilio_account(null, $1)`, [newSid()])).rows).toEqual([]);
    expect((await adminQuery(`select * from public.studio_twilio_account($1, $2)`, [US.studioId, caSid])).rows).toEqual([]);
    expect((await adminQuery(`select * from public.studio_twilio_account(null, null)`)).rows).toEqual([]);
  });
});

describe("0650: texts that could not be checked", () => {
  type Due = { account_sid: string; studio_id: string | null; marked: boolean; read_from: Date; phone_numbers: string[] };
  const next = (q: UserQuery) => one<Due | undefined>("select * from public.claim_twilio_inbound_check()", [], q);
  const note = async (sid: string, q: UserQuery) => (await one<{ r: boolean }>("select public.note_unchecked_twilio_inbound($1) as r", [sid], q)).r;
  const finish = (sid: string, through: string, q: UserQuery) => q(`select public.finish_twilio_inbound_check($1, clock_timestamp() ${through}::interval)`, [sid]);
  const readLongAgo = (sid: string, q: UserQuery) => q("update public.studio_twilio_accounts set inbound_checked_through = clock_timestamp() - interval '7 hours' where account_sid = $1", [sid]);
  const quiet = (work: (q: UserQuery) => Promise<void>) => inRolledBackTx(async (q) => {
    await q("update public.studio_twilio_accounts set inbound_unchecked_at = null, inbound_lease_until = null, inbound_checked_through = clock_timestamp()");
    await q("update public.studio_sms_senders set phone_number_sid = 'PN' || repeat('a', 32), phone_number = claimed_phone_number where studio_id = $1", [US.studioId]);
    await work(q);
  });
  it("a marked account is handed out once, with its numbers; until it is finished it comes back when the lease ends", () => quiet(async (q) => {
    expect(await next(q)).toBeUndefined();
    expect([await note(usSid, q), await note(usSid, q), await note(newSid(), q)]).toEqual([true, true, false]);
    const due = await next(q);
    expect(due).toMatchObject({ account_sid: usSid, studio_id: US.studioId, marked: true, phone_numbers: [expect.stringMatching(/^\+1/)] });
    expect(await next(q)).toBeUndefined();
    await q("update public.studio_twilio_accounts set inbound_lease_until = clock_timestamp() - interval '1 second' where account_sid = $1", [usSid]);
    expect(await next(q)).toMatchObject({ account_sid: usSid, marked: true });
    await finish(usSid, "+ '0'", q);
    expect(await next(q)).toBeUndefined();
  }));
  it("a text that arrives during the read marks the account again", () => quiet(async (q) => {
    await note(usSid, q);
    await next(q);
    await note(usSid, q);
    await finish(usSid, "+ '0'", q);
    expect(await next(q)).toMatchObject({ account_sid: usSid, marked: true });
  }));
  it("every account with a number is read again after six hours, a closed one only when marked", () => quiet(async (q) => {
    await readLongAgo(usSid, q);
    await readLongAgo(caSid, q);
    const due = await next(q);
    expect(due).toMatchObject({ account_sid: usSid, marked: false });
    expect(Date.now() - due!.read_from.getTime()).toBeGreaterThan(7.9 * 3_600_000);
    expect(await next(q)).toBeUndefined();
    await finish(usSid, "+ '0'", q);
    await readLongAgo(usSid, q);
    await q("update public.studio_twilio_accounts set state = 'closed' where account_sid = $1", [usSid]);
    expect(await next(q)).toBeUndefined();
    await note(usSid, q);
    expect(await next(q)).toMatchObject({ account_sid: usSid });
  }));
  it("the time read to never goes back, nor into the future", () => quiet(async (q) => {
    const through = async () => (await one<{ s: number }>("select extract(epoch from clock_timestamp() - inbound_checked_through)::float8 as s from public.studio_twilio_accounts where account_sid = $1", [usSid], q)).s;
    await finish(usSid, "- '3 days'", q);
    expect(await through()).toBeLessThan(60);
    await finish(usSid, "+ '3 days'", q);
    expect(await through()).toBeGreaterThanOrEqual(0);
  }));
  it("names the messages without a receipt", () => quiet(async (q) => {
    const [known, missed] = [`SM${randomBytes(16).toString("hex")}`, `SM${randomBytes(16).toString("hex")}`];
    await q("insert into public.sms_inbound_receipts (message_sid, kind) values ($1, 'stop')", [known]);
    const ask = async (sids: string[]) => (await one<{ r: string[] }>("select public.unrecorded_twilio_messages($1) as r", [sids], q)).r;
    expect(await ask([known, missed])).toEqual([missed]);
    expect(await ask([])).toEqual([]);
  }));
});

describe("0730: shared sender account history", () => {
  const withSender = async (test: (q: UserQuery, sender: string, phone: string) => Promise<void>) =>
    inRolledBackTx(async (q) => {
      const row = await one<{ sender: string }>(
        `update public.studio_sms_senders set phone_number_sid = $2, phone_number = claimed_phone_number
          where studio_id = $1 returning phone_number as sender`,
        [US.studioId, `PN${randomBytes(16).toString("hex")}`], q,
      );
      await test(q, row.sender, numberFor(randomUUID(), "B"));
    });
  const newEntry = async (q: UserQuery, phone: string) => {
    const id = randomUUID();
    await q(
      `insert into public.new_client_waitlist_entries
         (id, studio_id, name, email, phone, status, source, joined_at, joined_at_provenance)
       values ($1,$2,'Waiting',$3,$4,'waiting','public_booking',now(),'form')`,
      [id, US.studioId, `p-${id.slice(0, 8)}@harness.local`, phone],
    );
    return id;
  };
  const facts = async (q: UserQuery, phone: string, hashes: Array<{ key_id: string; hash: string }> = [], studio: string | null = null) =>
    (await one<{ f: { shared_stop_accounts?: string[] | null; keyring_gap: boolean; keywords: unknown[] } }>(
      "select public.sms_send_permission_facts($1, $2, null, $3::jsonb, $4::text[]) as f",
      [studio, phone, JSON.stringify(hashes), hashes.map((h) => h.key_id)], q,
    )).f;
  const sid = () => `SM${randomBytes(16).toString("hex")}`;
  it("an ignored restart has a receipt but no authority, even after assignment and recovery of a missed STOP", async () => {
    await withSender(async (q, sender, phone) => {
      const hashes = [{ key_id: "current", hash: randomBytes(32).toString("hex") }];
      const ignored = sid(), missed = sid(), later = sid();
      const keyword = (to: string | null, kind: "stop" | "start", message: string) => one(
        "select public.record_sms_keyword($1,$2,$3,$4,$5::jsonb,$6,$7::text[]) as result",
        [to, phone, kind, message, JSON.stringify(hashes), "current", ["current"]], q,
      );
      const pending = () => one("select public.unrecorded_twilio_messages($1) as missing", [[ignored, missed, later]], q);
      expect(await keyword(null, "start", ignored)).toEqual({ result: "noop" });
      expect((await facts(q, phone, hashes)).keywords).toEqual([]);
      expect(await keyword(sender, "start", later)).toEqual({ result: "noop" });
      expect(await pending()).toEqual({ missing: [missed] });
      expect(await keyword(sender, "stop", missed)).toEqual({ result: "recorded" });
      expect(await pending()).toEqual({ missing: [] });
      expect(await keyword(sender, "start", ignored)).toEqual({ result: "duplicate" });
      expect(await keyword(sender, "start", later)).toEqual({ result: "duplicate" });
      expect(await keyword(null, "start", sid())).toEqual({ result: "noop" });
      expect((await facts(q, phone, hashes)).keywords).toEqual([expect.objectContaining({ sender, stop_stands: true })]);
      expect(await keyword(sender, "start", sid())).toEqual({ result: "restored" });
      expect((await facts(q, phone, hashes)).keywords).toEqual([expect.objectContaining({ sender, stop_stands: false })]);
    });
  });
  it.each(["sent", "delivered", "skipped", "refused", "claimed", "unknown"])("uses a %s ledger note only for its actual recipient", async (status) => {
    await withSender(async (q, sender, phone) => {
      const entry = await newEntry(q, phone);
      const reached = status === "sent" || status === "delivered";
      const { id } = await one<{ id: string }>(
        `insert into public.sms_outbound_messages
           (studio_id,purpose,waitlist_entry_id,status,provider_message_sid,skip_reason)
         values ($1,'waitlist_join_acknowledgement',$2,$3,$4,$5) returning id`,
        [US.studioId, entry, status, reached ? sid() : null, status === "skipped" ? "opted_out" : null], q,
      );
      expect((await facts(q, phone)).shared_stop_accounts).toEqual([]);
      expect(await one("select public.note_sms_send_destination($1,$2,$3) as ok", [id, sender, phone], q)).toEqual({ ok: true });
      const unresolved = status === "unknown" || status === "claimed";
      expect((await facts(q, phone)).shared_stop_accounts).toEqual(reached ? [usSid] : unresolved ? null : []);
      expect((await facts(q, numberFor(randomUUID(), "B"))).shared_stop_accounts).toEqual([]);
      expect((await facts(q, phone, [], CA.studioId)).shared_stop_accounts).toBeNull();
    });
  });
  it.each(["texts", "email_only"])("respects the exact sender, hash and verified waitlist choice of %s", async (choice) => {
    await withSender(async (q, sender, phone) => {
      const entry = await newEntry(q, phone);
      const prior = { key_id: "prior", hash: randomBytes(32).toString("hex") };
      const current = { key_id: "current", hash: randomBytes(32).toString("hex") };
      await q(
        `insert into public.waitlist_sms_reconsent_events
          (studio_id,entry_id,nonce_hash,phone_hash,hash_key_id,sender_e164,wording_text,wording_version,choice,verification_method,ledger_watermark)
         values ($1,$2,$3,decode($4,'hex'),'prior',$5,'Test','v1',$6,$7,0)`,
        [US.studioId, entry, randomBytes(32), prior.hash, sender, choice, choice === "texts" ? "sms_otp" : "signed_link"],
      );
      expect((await facts(q, phone, [prior, current])).shared_stop_accounts).toEqual(choice === "texts" ? [usSid] : []);
      expect((await facts(q, phone, [current])).shared_stop_accounts).toEqual(choice === "texts" ? null : []);
    });
  });
  it("uses direct inbound history through rotation and rollback without disclosing any account to a studio", async () => {
    await withSender(async (q, sender, phone) => {
      const prior = { key_id: "prior", hash: randomBytes(32).toString("hex") };
      const current = { key_id: "current", hash: randomBytes(32).toString("hex") };
      const both = [prior, current];
      const keyword = (kind: string, active: string) => one(
        "select public.record_sms_keyword($1,$2,$3,$4,$5::jsonb,$6,$7::text[]) as result",
        [sender, phone, kind, sid(), JSON.stringify(both), active, ["prior", "current"]], q,
      );
      expect(await keyword("stop", "prior")).toEqual({ result: "recorded" });
      expect((await facts(q, phone, [current])).keyring_gap).toBe(true);
      expect((await facts(q, phone, both)).shared_stop_accounts).toEqual([usSid]);
      expect(await keyword("start", "current")).toEqual({ result: "restored" });
      const after = await facts(q, phone, both);
      expect(after.shared_stop_accounts).toEqual([usSid]);
      expect(after.keywords).toEqual([expect.objectContaining({ sender, stop_stands: false })]);
      expect((await facts(q, phone, both, CA.studioId)).shared_stop_accounts).toBeNull();
      const grants = async () => (await q(
        `select role_name, has_function_privilege(role_name, 'public.sms_send_permission_facts(uuid,text,timestamptz,jsonb,text[])', 'execute') as allowed
           from unnest(array['anon','authenticated','service_role']) role_name order by role_name`,
      )).rows;
      const expected = ["anon", "authenticated", "service_role"].map((role_name) => ({ role_name, allowed: role_name === "service_role" }));
      expect(await grants()).toEqual(expected);
      await q(inner(readFileSync("supabase/rollbacks/0730_sms_stop_copy_origin.down.sql", "utf8")));
      const before = await facts(q, phone, both);
      expect(before).not.toHaveProperty("shared_stop_accounts");
      expect(before.keywords).toEqual([expect.objectContaining({ sender, stop_stands: false })]);
      expect(await grants()).toEqual(expected);
      await q(inner(readFileSync("supabase/migrations/0730_sms_stop_copy_origin.sql", "utf8")));
      expect(await facts(q, phone, both)).toEqual(after);
      expect(await grants()).toEqual(expected);
    });
  });
});

describe("0650: applied while the older application is live, and taken back", () => {
  const withoutSubaccounts = async (q: UserQuery) => {
    await q("alter table public.studio_sms_senders disable trigger studio_sms_senders_account_guard");
    await q("update public.studio_sms_senders set account_owner = null, account_sid = null, account_country = null");
    await q("alter table public.studio_sms_senders enable trigger studio_sms_senders_account_guard");
    await q("delete from public.studio_texting_days");
    await q("delete from public.studio_texting_costs");
    await q(inner(LIMITS_DOWN));
    await q("delete from public.studio_twilio_accounts");
    await q(inner(DOWN));
  };
  it("every number held then becomes legacy whatever its country, and a claim without a number stays unknown", async () => {
    const [ca, us, none] = [await studioIn("before-ca", "CA"), await studioIn("before-us", "US"), await studioIn("before-none", "CA")];
    await withoutGuard(async () => { for (const s of [ca, us, none]) await claim(s, "CA"); });
    for (const s of [ca, us]) await buy(s);
    await inRolledBackTx(async (q) => {
      await withoutSubaccounts(q);
      await q(inner(UP));
      expect(await owned(ca, q)).toEqual({ owner: "legacy", sid: null, country: "CA" });
      expect(await owned(us, q)).toEqual({ owner: "legacy", sid: null, country: "US" });
      expect(await owned(none, q)).toEqual(NOBODY);
      expect((await q(`select count(*)::int as n from public.studio_sms_senders where phone_number_sid is not null and account_owner is distinct from 'legacy'`)).rows).toEqual([{ n: 0 }]);
    });
  });
  it("a released sender that still holds a number becomes legacy too, and is never rewritten afterwards", async () => {
    const gone = await studioIn("before-released", "CA");
    await withoutGuard(() => claim(gone, "CA"));
    await buy(gone);
    await inRolledBackTx(async (q) => {
      await withoutSubaccounts(q);
      await q("update public.studio_sms_senders set status = 'releasing' where studio_id = $1", [gone.studioId]);
      await q("update public.studio_sms_senders set status = 'released', released_at = now() where studio_id = $1", [gone.studioId]);
      const row = async () =>
        (await one<{ row: Record<string, unknown> }>("select to_jsonb(s) - array['account_owner', 'account_sid', 'account_country', 'updated_at'] as row from public.studio_sms_senders s where studio_id = $1", [gone.studioId], q)).row;
      const before = await row();
      await q(inner(UP));
      expect(await owned(gone, q)).toEqual({ owner: "legacy", sid: null, country: "CA" });
      expect(await row()).toEqual(before);
      expect((await q("select account_owner from public.studio_sms_sender_account(null, $1)", [before.phone_number])).rows).toEqual([{ account_owner: "legacy" }]);
      const refused = async (sql: string, why: RegExp) => {
        await q("savepoint s");
        await expect(q(sql)).rejects.toThrow(why);
        await q("rollback to savepoint s");
      };
      await refused(`update public.studio_sms_senders set last_test_ok_at = now() where id = '${before.id}'`, /a released sender is history/);
      await refused(inner(UP), /already exists/);
      expect(await one("select tgenabled as state from pg_trigger where tgrelid = 'public.studio_sms_senders'::regclass and tgname = 'studio_sms_senders_transition_guard'", [], q)).toEqual({ state: "O" });
    });
  });
  it("the way back is refused while any studio has a subaccount, and changes nothing", async () => {
    await inRolledBackTx(async (q) => {
      await q("savepoint s");
      await expect(q(inner(DOWN))).rejects.toThrow(/0650 rollback refused/);
      await q("rollback to savepoint s");
      expect(await owned(US, q)).toEqual({ owner: "hone", sid: usSid, country: "US" });
    });
  });
});
