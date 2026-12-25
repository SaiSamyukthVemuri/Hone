import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminQuery, asRole, closePool, seedStudio, type SeededStudio, type UserQuery } from "./helpers/harness";
import { inRolledBackTx } from "./helpers/deploy-first";
import { makeNumberAllocator } from "./helpers/sms-numbers";

const UP = readFileSync("supabase/migrations/0650_studio_sms_sender_account.sql", "utf8");
const DOWN = readFileSync("supabase/rollbacks/0650_studio_sms_sender_account.down.sql", "utf8");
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
  it("without a subaccount the owner stays unknown, and the next claim after it is made fills it", async () => {
    const late = await studioIn("owner-late", "CA");
    await claim(late, "CA");
    expect(await owned(late)).toEqual(NOBODY);
    const sid = await withAccount(late);
    expect(await owned(late)).toEqual(NOBODY);
    await stopClaim(late);
    expect(await claim(late, "CA")).toBe("claimed");
    expect(await owned(late)).toEqual({ owner: "hone", sid, country: "CA" });
  });
  it("a row that already has a number keeps an unknown owner at the next claim, because nobody knows who bought it", async () => {
    const bought = await studioIn("owner-bought", "US");
    await claim(bought, "US");
    await buy(bought);
    await stopClaim(bought);
    await withAccount(bought);
    expect(await claim(bought, "US")).toBe("claimed");
    expect(await owned(bought)).toEqual(NOBODY);
  });
  it("a suspended subaccount gives a new sender no owner", async () => {
    const stopped = await studioIn("owner-stopped", "US");
    await withAccount(stopped);
    expect(await setState(stopped, "suspended")).toBe("suspended");
    await claim(stopped, "US");
    expect(await owned(stopped)).toEqual(NOBODY);
  });
  it("never changes afterwards, and nobody else can write it", async () => {
    for (const change of ["account_owner = 'legacy'", "account_owner = null, account_sid = null, account_country = null", `account_sid = '${newSid()}'`, "account_country = 'CA'"]) {
      await expect(adminQuery(`update public.studio_sms_senders set ${change} where studio_id = $1`, [US.studioId])).rejects.toThrow(/write-once|violates check/);
    }
    const empty = await studioIn("owner-empty", "US");
    await claim(empty, "US");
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
      for (const call of ["begin_studio_twilio_account(null, null)", "save_studio_twilio_account(null, null, null)", "studio_twilio_account(null, null)", "studio_sms_sender_account(null, null)"]) {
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
    expect((await adminQuery(`select * from public.studio_sms_sender_account(null, '+16045550100')`)).rows).toEqual([]);
    expect((await adminQuery(`select * from public.studio_sms_sender_account(null, null)`)).rows).toEqual([]);
  });
  it("a subaccount by its id, and nothing for one Hone never made", async () => {
    expect((await adminQuery(`select * from public.studio_twilio_account(null, $1)`, [caSid])).rows).toEqual([{ studio_id: CA.studioId, account_sid: caSid, state: "active" }]);
    expect((await adminQuery(`select * from public.studio_twilio_account(null, $1)`, [newSid()])).rows).toEqual([]);
    expect((await adminQuery(`select * from public.studio_twilio_account($1, $2)`, [US.studioId, caSid])).rows).toEqual([]);
    expect((await adminQuery(`select * from public.studio_twilio_account(null, null)`)).rows).toEqual([]);
  });
});

describe("0650: applied while the older application is live, and taken back", () => {
  const withoutSubaccounts = async (q: UserQuery) => {
    await q("alter table public.studio_sms_senders disable trigger studio_sms_senders_account_guard");
    await q("update public.studio_sms_senders set account_owner = null, account_sid = null, account_country = null");
    await q("alter table public.studio_sms_senders enable trigger studio_sms_senders_account_guard");
    await q("delete from public.studio_twilio_accounts");
    await q(inner(DOWN));
  };
  it("every number held then becomes legacy whatever its country, and a claim without a number stays unknown", async () => {
    const [ca, us, none] = [await studioIn("before-ca", "CA"), await studioIn("before-us", "US"), await studioIn("before-none", "CA")];
    for (const s of [ca, us, none]) await claim(s, "CA");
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
  it("the way back is refused while any studio has a subaccount, and changes nothing", async () => {
    await inRolledBackTx(async (q) => {
      await q("savepoint s");
      await expect(q(inner(DOWN))).rejects.toThrow(/0650 rollback refused/);
      await q("rollback to savepoint s");
      expect(await owned(US, q)).toEqual({ owner: "hone", sid: usSid, country: "US" });
    });
  });
});
