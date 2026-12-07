import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseSmsPermissionFacts, smsSendVerdict } from "@/lib/sms/consent-ledger";
import { adminQuery, adminTx, asRole, asUser, closePool, seedMember, seedStudio, type SeededStudio } from "./helpers/harness";
import { registerStudioSenderNumbers } from "./helpers/sms-studio-sender-numbers";

// 0409 + 0410 against the migrated database (texting self-serve PR1; Sam, 4 Dec 2026).
//   * grants: both ledgers closed to every API role; the three functions are service_role only; the guard functions to nobody;
//   * studio members cannot create consent or clear a STOP (0211's guard keeps its intent);
//   * consent is per (studio, the client's own stored phone, purpose), with the exact wording and version;
//   * STOP to a sender blocks that sender only; START restores only on the same sender + phone, only purposes agreed with the studio;
//     a START to another sender restores nothing; there is no time-based reset; MessageSid makes a retry one event;
//   * an old row-only consent is NOT sendable (needs_fresh_consent), and its row is left exactly as it was.

const A_NUM = "+16045550100";
const B_NUM = "+16045550200";
const FNS = [
  "public.record_sms_consent(uuid, uuid, text, public.sms_consent_purpose[], text, text, text)",
  "public.record_sms_keyword(text, text, text, text, jsonb, text, text[])",
  "public.sms_send_permission_facts(uuid, text, timestamptz, jsonb, text[])",
  "public.record_sms_provider_stop(text, text, jsonb, text, text[])",
  "public.sms_stop_event_state(text, jsonb, text)",
];
const LEDGER_TABLES = ["public.sms_consent_events", "public.sms_keyword_events", "public.sms_inbound_receipts"];
const WORDING = "Text me appointment confirmations and reminders from Harness.\nMsg & data rates may apply.";
// 0426: the current wording (a v2 consent pauses for renewal: tests/db/sms-consent-renewal-0426.db.test.ts)
const VERSION = "appointment_sms_consent_v3";
const BOTH = "{appointment_confirmations,appointment_reminders}";

let S: SeededStudio;
let T: SeededStudio;
let member: { userId: string; practitionerId: string };
beforeAll(async () => {
  S = await seedStudio("sms-ledger-s");
  T = await seedStudio("sms-ledger-t");
  member = await seedMember(S, "sms-ledger-member");
  // 0427: per-sender STOP scope applies to studio senders; an unregistered number is Hone's shared number (blocks every sender).
  await registerStudioSenderNumbers("sms-ledger-num", [A_NUM, B_NUM]);
});
afterAll(async () => {
  await closePool();
});

/** A fresh client at `studio` with a unique NANP number; returns its id and E.164. */
async function client(studio: SeededStudio, opts: { legacyConsent?: boolean } = {}): Promise<{ id: string; e164: string }> {
  const tail = String(Math.floor(Math.random() * 1e7)).padStart(7, "0");
  const area = String(200 + Math.floor(Math.random() * 700));
  const id = randomUUID();
  await adminQuery(
    `insert into public.clients (id, studio_id, name, phone, sms_consent_at, sms_consent_source)
     values ($1, $2, 'Ledger client', $3, case when $4 then now() end, case when $4 then 'public_booking' end)`,
    [id, studio.studioId, `(${area}) ${tail.slice(0, 3)}-${tail.slice(3)}`, opts.legacyConsent ?? false],
  );
  return { id, e164: `+1${area}${tail}` };
}

/** Records consent for the client's CURRENT stored number (the agreed phone the booking would pass). */
const consent = async (studio: SeededStudio, clientId: string, purposes = BOTH, agreedPhone?: string) => {
  const phone =
    agreedPhone ??
    String((await adminQuery(`select public.sms_normalized_phone(phone) p from public.clients where id = $1`, [clientId])).rows[0]!.p);
  return adminQuery(`select public.record_sms_consent($1, $2, $3, $4::public.sms_consent_purpose[], $5, $6, 'public_booking') as n`, [
    studio.studioId,
    clientId,
    phone,
    purposes,
    WORDING,
    VERSION,
  ]).then((r) => Number(r.rows[0]!.n));
};

/** A VERIFIED consent event, written as the owner: stands in for the future server-side verification command (no PR1 path writes one). */
const verifiedConsent = (studio: SeededStudio, clientId: string, phone: string, purpose: string) =>
  adminQuery(
    `insert into public.sms_consent_events (studio_id, client_id, phone_e164, purpose, source, wording_text, wording_version, phone_verified_at, verification_method)
     values ($1, $2, $3, $4::public.sms_consent_purpose, 'public_booking', $5, $6, clock_timestamp(), 'sms_otp')`,
    [studio.studioId, clientId, phone, purpose, WORDING, VERSION],
  );

const keyword = (sender: string | null, phone: string, kind: "stop" | "start", sid: string | null = `SM${randomUUID().replace(/-/g, "")}`) =>
  adminQuery(`select public.record_sms_keyword($1, $2, $3, $4) as r`, [sender, phone, kind, sid]).then((r) => String(r.rows[0]!.r));

async function verdict(studio: SeededStudio, phone: string, purpose: "appointment_confirmations" | "appointment_reminders", sender: string) {
  const r = await adminQuery(`select public.sms_send_permission_facts($1, $2) as f`, [studio.studioId, phone]);
  const facts = parseSmsPermissionFacts(r.rows[0]!.f);
  expect(facts).not.toBeNull();
  return smsSendVerdict(facts!, { purpose, sender });
}

describe("grants", () => {
  it("both ledgers: no privilege for anon, authenticated or service_role, and RLS is forced", async () => {
    for (const table of LEDGER_TABLES) {
      for (const role of ["anon", "authenticated", "service_role"]) {
        const r = await adminQuery(`select has_table_privilege($1, $2, 'select, insert, update, delete, truncate, references, trigger') p`, [
          role,
          table,
        ]);
        expect(r.rows[0]!.p, `${role} on ${table}`).toBe(false);
      }
      const rls = await adminQuery(`select relrowsecurity r, relforcerowsecurity f from pg_class where oid = $1::regclass`, [table]);
      expect(rls.rows[0]).toEqual({ r: true, f: true });
    }
  });

  it("the three functions: execute for service_role only; the guards for no API role", async () => {
    for (const fn of FNS) {
      const r = await adminQuery(
        `select has_function_privilege('anon', $1, 'execute') a, has_function_privilege('authenticated', $1, 'execute') u,
                has_function_privilege('service_role', $1, 'execute') s`,
        [fn],
      );
      expect(r.rows[0], fn).toEqual({ a: false, u: false, s: true });
      const pub = await adminQuery(
        `select exists (select 1 from pg_proc p, aclexplode(p.proacl) a where p.oid = $1::regprocedure and a.grantee = 0) x`,
        [fn],
      );
      expect(pub.rows[0]!.x, `${fn} PUBLIC`).toBe(false);
    }
    for (const fn of ["public.sms_consent_events_guard()", "public.sms_keyword_events_guard()"]) {
      const r = await adminQuery(
        `select has_function_privilege('anon', $1, 'execute') a, has_function_privilege('authenticated', $1, 'execute') u,
                has_function_privilege('service_role', $1, 'execute') s`,
        [fn],
      );
      expect(r.rows[0], fn).toEqual({ a: false, u: false, s: false });
    }
  });

  it("raw reads and writes by every API role are refused", async () => {
    for (const role of ["anon", "authenticated", "service_role"] as const) {
      for (const sql of [
        "select * from public.sms_consent_events",
        "select * from public.sms_keyword_events",
        "insert into public.sms_keyword_events (sender_e164, phone_e164, kind, source) values (null, '+16045550199', 'start', 'twilio_inbound')",
      ]) {
        await expect(asRole(role, (q) => q(sql))).rejects.toMatchObject({ code: "42501" });
      }
    }
  });
});

describe("studio members cannot create consent or clear a STOP", () => {
  it("a member cannot call the writers or the reader", async () => {
    const c = await client(S);
    for (const sql of [
      `select public.record_sms_consent('${S.studioId}', '${c.id}', '${c.e164}', '${BOTH}', 'x', 'v1', 'public_booking')`,
      `select public.record_sms_keyword('${A_NUM}', '${c.e164}', 'start', null)`,
      `select public.sms_send_permission_facts('${S.studioId}', '${c.e164}')`,
    ]) {
      await expect(asUser(member.userId, (q) => q(sql))).rejects.toMatchObject({ code: "42501" });
    }
  });

  it("0211's guard is unchanged: a member still cannot stamp consent on a client row", async () => {
    const c = await client(S);
    await expect(
      asUser(member.userId, (q) => q(`update public.clients set sms_consent_at = now(), sms_consent_source = 'public_booking' where id = $1`, [c.id])),
    ).rejects.toMatchObject({ code: "42501" });
  });
});

describe("consent per studio + phone + purpose, with the exact wording", () => {
  it("records one row per purpose, bound to the client's own stored number, wording and version verbatim", async () => {
    const c = await client(S);
    expect(await consent(S, c.id)).toBe(2);
    const rows = await adminQuery(
      `select purpose::text, phone_e164, wording_text, wording_version, source from public.sms_consent_events where client_id = $1 order by purpose`,
      [c.id],
    );
    expect(rows.rows).toEqual([
      { purpose: "appointment_confirmations", phone_e164: c.e164, wording_text: WORDING, wording_version: VERSION, source: "public_booking" },
      { purpose: "appointment_reminders", phone_e164: c.e164, wording_text: WORDING, wording_version: VERSION, source: "public_booking" },
    ]);
  });

  it("Codex 4794836179: consent binds to the phone AGREED with; if the stored phone changed before the write, nothing is recorded", async () => {
    const c = await client(S);
    // A practitioner changes the client's phone between the booking's read and the RPC.
    await adminQuery(`update public.clients set phone = '+16045550177' where id = $1`, [c.id]);
    expect(await consent(S, c.id, BOTH, c.e164)).toBe(0);
    const n = await adminQuery(`select count(*)::int n from public.sms_consent_events where client_id = $1`, [c.id]);
    expect(n.rows[0]!.n).toBe(0);
    // The agreed phone that matches the stored one records normally.
    expect(await consent(S, c.id, BOTH, "+16045550177")).toBe(2);
    // A typed-format agreed phone is normalized before the comparison.
    expect(await consent(S, c.id, BOTH, "(604) 555-0177")).toBe(2);
  });

  it("a consent is per purpose: confirmations only does not allow reminders", async () => {
    const c = await client(S);
    await consent(S, c.id, "{appointment_confirmations}");
    expect(await verdict(S, c.e164, "appointment_confirmations", A_NUM)).toEqual({ ok: true });
    expect(await verdict(S, c.e164, "appointment_reminders", A_NUM)).toEqual({ ok: false, reason: "no_consent_for_purpose" });
  });

  it("consent is per studio: another studio holds none for the same number", async () => {
    const c = await client(S);
    await consent(S, c.id);
    expect(await verdict(T, c.e164, "appointment_reminders", A_NUM)).toEqual({ ok: false, reason: "no_consent_for_purpose" });
  });

  it("a phone change leaves the consent with the old number: the new number has none", async () => {
    const c = await client(S);
    await consent(S, c.id);
    await adminQuery(`update public.clients set phone = '+16045550111' where id = $1`, [c.id]);
    expect(await verdict(S, "+16045550111", "appointment_reminders", A_NUM)).toMatchObject({ ok: false });
  });

  it("the booking path cannot claim a verified phone: record_sms_consent takes no verification argument and writes unverified rows", async () => {
    const args = await adminQuery(
      `select pg_get_function_arguments('public.record_sms_consent(uuid, uuid, text, public.sms_consent_purpose[], text, text, text)'::regprocedure) a`,
    );
    expect(String(args.rows[0]!.a)).not.toMatch(/verif/i);
    const c = await client(S);
    await consent(S, c.id);
    const rows = await adminQuery(`select phone_verified_at, verification_method from public.sms_consent_events where client_id = $1`, [c.id]);
    expect(rows.rows).toEqual([
      { phone_verified_at: null, verification_method: null },
      { phone_verified_at: null, verification_method: null },
    ]);
  });

  it("refuses: no wording or version, a client of another studio, an unsendable number, no purposes", async () => {
    const c = await client(S);
    const call = (studio: string, clientId: string, purposes: string, wording: string | null, version: string | null) =>
      adminQuery(`select public.record_sms_consent($1, $2, $3, $4::public.sms_consent_purpose[], $5, $6, 'public_booking')`, [
        studio,
        clientId,
        c.e164,
        purposes,
        wording,
        version,
      ]);
    await expect(call(S.studioId, c.id, BOTH, null, VERSION)).rejects.toMatchObject({ code: "22023" });
    await expect(call(S.studioId, c.id, BOTH, WORDING, null)).rejects.toMatchObject({ code: "22023" });
    await expect(call(T.studioId, c.id, BOTH, WORDING, VERSION)).rejects.toMatchObject({ code: "P0002" });
    await expect(call(S.studioId, c.id, "{}", WORDING, VERSION)).rejects.toMatchObject({ code: "22023" });
    await expect(call(S.studioId, S.clientId, BOTH, WORDING, VERSION)).rejects.toMatchObject({ code: "22023" }); // seeded client has no phone
  });

  it("append-only: no update, delete or truncate, even by the owner; deleted only with its client", async () => {
    const c = await client(S);
    await consent(S, c.id);
    await expect(adminQuery(`update public.sms_consent_events set wording_version = 'x' where client_id = $1`, [c.id])).rejects.toMatchObject({
      code: "23514",
    });
    await expect(adminQuery(`delete from public.sms_consent_events where client_id = $1`, [c.id])).rejects.toMatchObject({ code: "23514" });
    await expect(adminTx((q) => q(`truncate public.sms_consent_events`))).rejects.toMatchObject({ code: "23514" });
    await adminQuery(`delete from public.clients where id = $1`, [c.id]);
    const n = await adminQuery(`select count(*)::int n from public.sms_consent_events where client_id = $1`, [c.id]);
    expect(n.rows[0]!.n).toBe(0);
  });
});

describe("STOP and START keyed (sender number, client phone)", () => {
  it("STOP to A blocks every purpose from A at once, even with consent, and from B too (Sam, 7 Dec 2026: STOP is phone-wide)", async () => {
    const c = await client(S);
    await consent(S, c.id);
    expect(await keyword(A_NUM, c.e164, "stop")).toBe("recorded");
    expect(await verdict(S, c.e164, "appointment_confirmations", A_NUM)).toEqual({ ok: false, reason: "stopped" });
    expect(await verdict(S, c.e164, "appointment_reminders", A_NUM)).toEqual({ ok: false, reason: "stopped" });
    expect(await verdict(S, c.e164, "appointment_reminders", B_NUM)).toEqual({ ok: false, reason: "stopped" });
  });

  it("START to the same number from the same phone restores, immediately (no time-based rule), only the agreed purposes", async () => {
    const c = await client(S);
    await consent(S, c.id, "{appointment_confirmations}");
    await keyword(A_NUM, c.e164, "stop");
    // Zero seconds after the STOP: there is no elapsed-time window.
    expect(await keyword(A_NUM, c.e164, "start")).toBe("restored");
    expect(await verdict(S, c.e164, "appointment_confirmations", A_NUM)).toEqual({ ok: true });
    expect(await verdict(S, c.e164, "appointment_reminders", A_NUM)).toEqual({ ok: false, reason: "no_consent_for_purpose" });
    // START created no consent.
    const n = await adminQuery(`select count(*)::int n from public.sms_consent_events where client_id = $1`, [c.id]);
    expect(n.rows[0]!.n).toBe(1);
  });

  it("Sam 7 Dec: START restores ONLY the number that received it: START to B restores B, A stays stopped; START to A then restores A", async () => {
    const c = await client(S);
    await consent(S, c.id);
    await keyword(A_NUM, c.e164, "stop");
    expect(await keyword(B_NUM, c.e164, "start")).toBe("restored");
    expect(await verdict(S, c.e164, "appointment_reminders", B_NUM)).toEqual({ ok: true });
    expect(await verdict(S, c.e164, "appointment_reminders", A_NUM)).toEqual({ ok: false, reason: "stopped" });
    // A second START to B lifts nothing more and writes nothing.
    expect(await keyword(B_NUM, c.e164, "start")).toBe("noop");
    const n = await adminQuery(`select count(*)::int n from public.sms_keyword_events where phone_e164 = $1`, [c.e164]);
    expect(n.rows[0]!.n).toBe(2);
    expect(await keyword(A_NUM, c.e164, "start")).toBe("restored");
    expect(await verdict(S, c.e164, "appointment_reminders", A_NUM)).toEqual({ ok: true });
    // A START to A lifted A only: a new STOP to B blocks A again until A is started again.
    await keyword(B_NUM, c.e164, "stop");
    expect(await verdict(S, c.e164, "appointment_reminders", A_NUM)).toEqual({ ok: false, reason: "stopped" });
    expect(await keyword(A_NUM, c.e164, "start")).toBe("restored");
    expect(await verdict(S, c.e164, "appointment_reminders", A_NUM)).toEqual({ ok: true });
    expect(await verdict(S, c.e164, "appointment_reminders", B_NUM)).toEqual({ ok: false, reason: "stopped" });
  });

  it("START from a different phone restores nothing for the stopped one", async () => {
    const c = await client(S);
    const other = await client(S);
    await consent(S, c.id);
    await keyword(A_NUM, c.e164, "stop");
    expect(await keyword(A_NUM, other.e164, "start")).toBe("noop");
    expect(await verdict(S, c.e164, "appointment_reminders", A_NUM)).toEqual({ ok: false, reason: "stopped" });
  });

  it("START with nothing standing, or a second START, is a no-op with no event; a STOP after START blocks again", async () => {
    const c = await client(S);
    await consent(S, c.id);
    expect(await keyword(A_NUM, c.e164, "start")).toBe("noop");
    await keyword(A_NUM, c.e164, "stop");
    expect(await keyword(A_NUM, c.e164, "start")).toBe("restored");
    expect(await keyword(A_NUM, c.e164, "start")).toBe("noop");
    await keyword(A_NUM, c.e164, "stop");
    expect(await verdict(S, c.e164, "appointment_reminders", A_NUM)).toEqual({ ok: false, reason: "stopped" });
    const kinds = await adminQuery(`select kind from public.sms_keyword_events where phone_e164 = $1 order by occurred_at, kind`, [c.e164]);
    expect(kinds.rows.map((r) => r.kind)).toEqual(["stop", "start", "stop"]);
  });

  it("Codex 4794836186: a NOOP START's MessageSid is remembered, so its retry after a later STOP is a duplicate and the STOP stands", async () => {
    const c = await client(S);
    await consent(S, c.id);
    const sid1 = `SM${randomUUID().replace(/-/g, "")}`;
    expect(await keyword(A_NUM, c.e164, "start", sid1)).toBe("noop"); // nothing to restore: no state change
    expect(await keyword(A_NUM, c.e164, "stop")).toBe("recorded");
    expect(await keyword(A_NUM, c.e164, "start", sid1)).toBe("duplicate"); // the retry of the old START
    expect(await verdict(S, c.e164, "appointment_reminders", A_NUM)).toEqual({ ok: false, reason: "stopped" });
    // The noop wrote no keyword event (receipt-level dedup only).
    const n = await adminQuery(`select count(*)::int n from public.sms_keyword_events where message_sid = $1`, [sid1]);
    expect(n.rows[0]!.n).toBe(0);
  });

  it("the same MessageSid twice is one event (a provider retry)", async () => {
    const c = await client(S);
    const sid = `SM${randomUUID().replace(/-/g, "")}`;
    expect(await keyword(A_NUM, c.e164, "stop", sid)).toBe("recorded");
    expect(await keyword(A_NUM, c.e164, "stop", sid)).toBe("duplicate");
    const n = await adminQuery(`select count(*)::int n from public.sms_keyword_events where message_sid = $1`, [sid]);
    expect(n.rows[0]!.n).toBe(1);
  });

  it("a STOP with an unknown sender blocks every sender and no START lifts it; a START needs a usable number", async () => {
    const c = await client(S);
    await consent(S, c.id);
    expect(await keyword("not a number", c.e164, "stop")).toBe("recorded");
    expect(await keyword(A_NUM, c.e164, "start")).toBe("noop");
    expect(await keyword(null, c.e164, "start")).toBe("noop");
    expect(await verdict(S, c.e164, "appointment_reminders", A_NUM)).toEqual({ ok: false, reason: "stopped" });
    expect(await verdict(S, c.e164, "appointment_reminders", B_NUM)).toEqual({ ok: false, reason: "stopped" });
    expect(await keyword(A_NUM, "abc", "stop")).toBe("nothing_to_stop");
  });

  it("no clock rule exists in the writer or the reader", () => {
    const sql = readFileSync("supabase/migrations/0410_sms_stop_start_ledger.sql", "utf8");
    const writer = sql.slice(sql.indexOf("create or replace function public.record_sms_keyword("), sql.indexOf("-- 3. The one reader"));
    expect(writer).not.toMatch(/interval|now\(\)\s*-/i);
  });

  it("the keyword ledger is append-only and survives client deletion", async () => {
    const c = await client(S);
    await keyword(A_NUM, c.e164, "stop");
    await expect(adminQuery(`delete from public.sms_keyword_events where phone_e164 = $1`, [c.e164])).rejects.toMatchObject({ code: "23514" });
    await adminQuery(`delete from public.clients where id = $1`, [c.id]);
    const n = await adminQuery(`select count(*)::int n from public.sms_keyword_events where phone_e164 = $1`, [c.e164]);
    expect(n.rows[0]!.n).toBe(1);
  });
});

describe("Sam's rulings of 4 Dec 2026 (second round)", () => {
  const providerStop = (sender: string | null, phone: string) =>
    adminQuery(`select public.record_sms_provider_stop($1, $2) as r`, [sender, phone]).then((r) => String(r.rows[0]!.r));

  it("Twilio 21610 is a STOP on that sender, idempotently; it blocks every sender; a START to that sender lifts that sender only", async () => {
    const c = await client(S);
    await consent(S, c.id);
    expect(await providerStop(A_NUM, c.e164)).toBe("recorded");
    expect(await providerStop(A_NUM, c.e164)).toBe("already_stopped");
    const n = await adminQuery(`select count(*)::int n from public.sms_keyword_events where phone_e164 = $1 and source = 'provider_21610'`, [c.e164]);
    expect(n.rows[0]!.n).toBe(1);
    expect(await verdict(S, c.e164, "appointment_reminders", A_NUM)).toEqual({ ok: false, reason: "stopped" });
    expect(await verdict(S, c.e164, "appointment_reminders", B_NUM)).toEqual({ ok: false, reason: "stopped" });
    expect(await keyword(A_NUM, c.e164, "start")).toBe("restored");
    expect(await verdict(S, c.e164, "appointment_reminders", A_NUM)).toEqual({ ok: true });
    expect(await verdict(S, c.e164, "appointment_reminders", B_NUM)).toEqual({ ok: false, reason: "stopped" });
    expect(await providerStop(A_NUM, "abc")).toBe("nothing_to_stop");
  });

  it("21610 -> fresh (verified) consent -> 21610 again: the consent lifts nothing (Sam, 7 Dec 2026); the writer still records a NEW provider STOP newer than the consent", async () => {
    const c = await client(S);
    expect(await providerStop(null, c.e164)).toBe("recorded"); // Messaging Service: unknown sender
    expect(await verdict(S, c.e164, "appointment_reminders", A_NUM)).toEqual({ ok: false, reason: "stopped" });
    await consent(S, c.id); // an UNVERIFIED fresh consent lifts nothing
    expect(await verdict(S, c.e164, "appointment_reminders", A_NUM)).toEqual({ ok: false, reason: "stopped" });
    expect(await providerStop(null, c.e164)).toBe("already_stopped");
    await verifiedConsent(S, c.id, c.e164, "appointment_reminders"); // a VERIFIED fresh consent no longer lifts an unknown-sender STOP
    expect(await verdict(S, c.e164, "appointment_reminders", A_NUM)).toEqual({ ok: false, reason: "stopped" });
    expect(await providerStop(null, c.e164)).toBe("recorded"); // a 21610 after it is a fresh fact
    const newer = await adminQuery(
      `select (select max(occurred_at) from public.sms_keyword_events where phone_e164 = $1 and kind = 'stop')
            > (select max(created_at) from public.sms_consent_events where phone_e164 = $1 and phone_verified_at is not null) as later`,
      [c.e164],
    );
    expect(newer.rows[0]!.later).toBe(true);
    expect(await verdict(S, c.e164, "appointment_reminders", A_NUM)).toEqual({ ok: false, reason: "stopped" });
    expect(await providerStop(null, c.e164)).toBe("already_stopped");
  });

  it("sms_stop_event_state: the STOP's own time; lifted only by a later START on the same sender", async () => {
    const c = await client(S);
    const sid = `SM${randomUUID().replace(/-/g, "")}`;
    await keyword(A_NUM, c.e164, "stop", sid);
    const state = async () => (await adminQuery(`select public.sms_stop_event_state($1) as s`, [sid])).rows[0]!.s as { occurred_at: string; lifted: boolean };
    const first = await state();
    expect(first.lifted).toBe(false);
    await keyword(B_NUM, c.e164, "start"); // another sender: restores B only; A's STOP is not lifted
    expect((await state()).lifted).toBe(false);
    await keyword(A_NUM, c.e164, "start");
    const after = await state();
    expect(after.lifted).toBe(true);
    expect(after.occurred_at).toBe(first.occurred_at);
    expect((await adminQuery(`select public.sms_stop_event_state('SMnone') as s`)).rows[0]!.s).toBeNull();
  });

  it("Sam 7 Dec: a legacy (unknown-sender) STOP stays suppressed until its scope is resolved: no START, no unverified and no VERIFIED consent lifts it", async () => {
    const c = await client(S);
    const sameAtT = await client(T);
    await adminQuery(`update public.clients set phone = $2 where id = $1`, [sameAtT.id, c.e164]); // the same person at studio T
    await consent(S, c.id); // consent BEFORE the STOP
    await consent(T, sameAtT.id);
    await keyword("unusable", c.e164, "stop"); // an unknown-sender STOP, like the legacy backfill
    expect(await keyword(A_NUM, c.e164, "start")).toBe("noop");
    expect(await verdict(S, c.e164, "appointment_reminders", A_NUM)).toEqual({ ok: false, reason: "stopped" });
    await consent(S, c.id); // fresh worded consent to S, after the STOP, but UNVERIFIED (the booking form's)
    expect(await verdict(S, c.e164, "appointment_reminders", A_NUM)).toEqual({ ok: false, reason: "stopped" });
    await verifiedConsent(S, c.id, c.e164, "appointment_reminders");
    expect(await verdict(S, c.e164, "appointment_reminders", A_NUM)).toEqual({ ok: false, reason: "stopped" });
    expect(await verdict(S, c.e164, "appointment_confirmations", A_NUM)).toEqual({ ok: false, reason: "stopped" });
    expect(await keyword(A_NUM, c.e164, "start")).toBe("noop");
    expect(await verdict(T, c.e164, "appointment_reminders", A_NUM)).toEqual({ ok: false, reason: "stopped" });
  });

  it("ORDER IS THE SEQUENCE: a STOP and a later START with IDENTICAL occurred_at still restore (START wins by seq)", async () => {
    const c = await client(S);
    await consent(S, c.id);
    const at = "2026-12-05T10:00:00.123456+00";
    await adminQuery(
      `insert into public.sms_keyword_events (sender_e164, phone_e164, kind, source, occurred_at) values ($1, $2, 'stop', 'twilio_inbound', $3)`,
      [A_NUM, c.e164, at],
    );
    expect(await verdict(S, c.e164, "appointment_reminders", A_NUM)).toEqual({ ok: false, reason: "stopped" });
    await adminQuery(
      `insert into public.sms_keyword_events (sender_e164, phone_e164, kind, source, occurred_at) values ($1, $2, 'start', 'twilio_inbound', $3)`,
      [A_NUM, c.e164, at],
    );
    expect(await verdict(S, c.e164, "appointment_reminders", A_NUM)).toEqual({ ok: true });
    // And the reverse order at the same instant: the STOP (higher seq) stands.
    await adminQuery(
      `insert into public.sms_keyword_events (sender_e164, phone_e164, kind, source, occurred_at) values ($1, $2, 'stop', 'twilio_inbound', $3)`,
      [A_NUM, c.e164, at],
    );
    expect(await verdict(S, c.e164, "appointment_reminders", A_NUM)).toEqual({ ok: false, reason: "stopped" });
    // record_sms_keyword and sms_stop_event_state order by seq too: a START now restores.
    expect(await keyword(A_NUM, c.e164, "start")).toBe("restored");
  });

  it("two keywords in ONE transaction are ordered (clock_timestamp): STOP then START restores", async () => {
    const c = await client(S);
    await consent(S, c.id);
    await adminTx(async (q) => {
      await q(`select public.record_sms_keyword($1, $2, 'stop', null)`, [A_NUM, c.e164]);
      const r = await q(`select public.record_sms_keyword($1, $2, 'start', null) as r`, [A_NUM, c.e164]);
      expect(r.rows[0]!.r).toBe("restored");
    });
    const order = await adminQuery(
      `select (max(occurred_at) filter (where kind = 'start')) > (max(occurred_at) filter (where kind = 'stop')) as later
         from public.sms_keyword_events where phone_e164 = $1`,
      [c.e164],
    );
    expect(order.rows[0]!.later).toBe(true);
    expect(await verdict(S, c.e164, "appointment_reminders", A_NUM)).toEqual({ ok: true });
  });
});

describe("old consent is not sendable (Sam, 4 Dec 2026), and its rows are left as they were", () => {
  it("count impact: three row-only consents need a fresh opt-in, one worded consent sends; the rows are unchanged", async () => {
    const studio = await seedStudio("sms-ledger-legacy");
    const legacy = [await client(studio, { legacyConsent: true }), await client(studio, { legacyConsent: true }), await client(studio, { legacyConsent: true })];
    const fresh = await client(studio, { legacyConsent: true });
    await consent(studio, fresh.id);

    const verdicts = await Promise.all([...legacy, fresh].map((c) => verdict(studio, c.e164, "appointment_reminders", A_NUM)));
    expect(verdicts.filter((v) => !v.ok && v.reason === "needs_fresh_consent")).toHaveLength(3);
    expect(verdicts.filter((v) => v.ok)).toHaveLength(1);

    const counts = await adminQuery(
      `select count(*) filter (where c.sms_consent_at is not null)::int as row_consents,
              count(*) filter (where exists (select 1 from public.sms_consent_events e
                                              where e.studio_id = c.studio_id and e.phone_e164 = public.sms_normalized_phone(c.phone)))::int as sendable
         from public.clients c where c.studio_id = $1`,
      [studio.studioId],
    );
    expect(counts.rows[0]).toEqual({ row_consents: 4, sendable: 1 });
    // Not deleted or rewritten: every row-level consent is still on its row.
    const untouched = await adminQuery(`select count(*)::int n from public.clients where id = any($1) and sms_consent_at is not null`, [
      legacy.map((c) => c.id),
    ]);
    expect(untouched.rows[0]!.n).toBe(3);
  });
});
