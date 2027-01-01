import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseSmsPermissionFacts, rowStopStands, smsSendVerdict } from "@/lib/sms/consent-ledger";
import { adminQuery, adminTx, asRole, asUser, closePool, seedMember, seedStudio, type SeededStudio } from "./helpers/harness";
import { registerStudioSenderNumbers } from "./helpers/sms-studio-sender-numbers";
const A_NUM = "+16045550100";
const B_NUM = "+16045550200";
const FNS = [
  "public.record_sms_consent(uuid, uuid, text, public.sms_consent_purpose[], text, text, text)",
  "public.record_sms_keyword(text, text, text, text, jsonb, text, text[])",
  "public.sms_send_permission_facts(uuid, text, timestamptz, jsonb, text[])",
  "public.record_sms_provider_stop(text, text, jsonb, text, text[])",
  "public.sms_stop_event_state(text, jsonb, text)",
  "public.record_sms_stop_holds(text, timestamptz, uuid[], uuid[])",
];
const LEDGER_TABLES = ["public.sms_consent_events", "public.sms_keyword_events", "public.sms_inbound_receipts", "public.sms_stop_holds"];
const WORDING = "Text me appointment confirmations and reminders from Harness.\nMsg & data rates may apply.";
const VERSION = "appointment_sms_consent_v3";
const BOTH = "{appointment_confirmations,appointment_reminders}";
let S: SeededStudio;
let T: SeededStudio;
let member: { userId: string; practitionerId: string };
beforeAll(async () => {
  S = await seedStudio("sms-ledger-s");
  T = await seedStudio("sms-ledger-t");
  member = await seedMember(S, "sms-ledger-member");
  await registerStudioSenderNumbers("sms-ledger-num", [A_NUM, B_NUM]);
});
afterAll(async () => {
  await closePool();
});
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
    for (const fn of ["public.sms_consent_events_guard()", "public.sms_keyword_events_guard()", "public.sms_stop_holds_guard()"]) {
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
        "select * from public.sms_stop_holds",
        "delete from public.sms_stop_holds",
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
  it("consent binds to the phone AGREED with; if the stored phone changed before the write, nothing is recorded", async () => {
    const c = await client(S);
    await adminQuery(`update public.clients set phone = '+16045550177' where id = $1`, [c.id]);
    expect(await consent(S, c.id, BOTH, c.e164)).toBe(0);
    const n = await adminQuery(`select count(*)::int n from public.sms_consent_events where client_id = $1`, [c.id]);
    expect(n.rows[0]!.n).toBe(0);
    expect(await consent(S, c.id, BOTH, "+16045550177")).toBe(2);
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
    await expect(call(S.studioId, S.clientId, BOTH, WORDING, VERSION)).rejects.toMatchObject({ code: "22023" });
  });
  it("append-only: no update, delete or truncate, even by the owner; deleted only with its client", async () => {
    const c = await client(S);
    await consent(S, c.id);
    await expect(adminQuery(`update public.sms_consent_events set wording_version = 'x' where client_id = $1`, [c.id])).rejects.toMatchObject({
      code: "23514",
    });
    await expect(adminQuery(`delete from public.sms_consent_events where client_id = $1`, [c.id])).rejects.toMatchObject({ code: "23514" });
    await expect(adminTx((q) => q(`truncate public.sms_consent_events`))).rejects.toMatchObject({ code: "0A000" });
    await expect(adminTx((q) => q(`truncate public.sms_consent_events, public.sms_client_consent_bindings`))).rejects.toMatchObject({ code: "23514" });
    await adminQuery(`delete from public.clients where id = $1`, [c.id]);
    const n = await adminQuery(`select count(*)::int n from public.sms_consent_events where client_id = $1`, [c.id]);
    expect(n.rows[0]!.n).toBe(0);
  });
});
describe("STOP and START keyed (sender number, client phone)", () => {
  it("STOP to A blocks every purpose from A at once, even with consent, and nothing from B (owner decision, 11 Dec 2026: STOP is per number)", async () => {
    const c = await client(S);
    await consent(S, c.id);
    expect(await keyword(A_NUM, c.e164, "stop")).toBe("recorded");
    expect(await verdict(S, c.e164, "appointment_confirmations", A_NUM)).toEqual({ ok: false, reason: "stopped" });
    expect(await verdict(S, c.e164, "appointment_reminders", A_NUM)).toEqual({ ok: false, reason: "stopped" });
    expect(await verdict(S, c.e164, "appointment_reminders", B_NUM)).toEqual({ ok: true });
  });
  it("START to the same number from the same phone restores, immediately (no time-based rule), only the agreed purposes", async () => {
    const c = await client(S);
    await consent(S, c.id, "{appointment_confirmations}");
    await keyword(A_NUM, c.e164, "stop");
    expect(await keyword(A_NUM, c.e164, "start")).toBe("restored");
    expect(await verdict(S, c.e164, "appointment_confirmations", A_NUM)).toEqual({ ok: true });
    expect(await verdict(S, c.e164, "appointment_reminders", A_NUM)).toEqual({ ok: false, reason: "no_consent_for_purpose" });
    const n = await adminQuery(`select count(*)::int n from public.sms_consent_events where client_id = $1`, [c.id]);
    expect(n.rows[0]!.n).toBe(1);
  });
  it("owner decision, 11 Dec: START restores ONLY the number that received it: START to B after a STOP to A is a noop; START to A restores A", async () => {
    const c = await client(S);
    await consent(S, c.id);
    await keyword(A_NUM, c.e164, "stop");
    expect(await keyword(B_NUM, c.e164, "start")).toBe("noop");
    expect(await verdict(S, c.e164, "appointment_reminders", B_NUM)).toEqual({ ok: true });
    expect(await verdict(S, c.e164, "appointment_reminders", A_NUM)).toEqual({ ok: false, reason: "stopped" });
    const n = await adminQuery(`select count(*)::int n from public.sms_keyword_events where phone_e164 = $1`, [c.e164]);
    expect(n.rows[0]!.n).toBe(1);
    expect(await keyword(A_NUM, c.e164, "start")).toBe("restored");
    expect(await verdict(S, c.e164, "appointment_reminders", A_NUM)).toEqual({ ok: true });
    await keyword(B_NUM, c.e164, "stop");
    expect(await verdict(S, c.e164, "appointment_reminders", A_NUM)).toEqual({ ok: true });
    expect(await verdict(S, c.e164, "appointment_reminders", B_NUM)).toEqual({ ok: false, reason: "stopped" });
    expect(await keyword(A_NUM, c.e164, "start")).toBe("noop");
    expect(await keyword(B_NUM, c.e164, "start")).toBe("restored");
    expect(await verdict(S, c.e164, "appointment_reminders", B_NUM)).toEqual({ ok: true });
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
  it("a NOOP START's MessageSid is remembered, so its retry after a later STOP is a duplicate and the STOP stands", async () => {
    const c = await client(S);
    await consent(S, c.id);
    const sid1 = `SM${randomUUID().replace(/-/g, "")}`;
    expect(await keyword(A_NUM, c.e164, "start", sid1)).toBe("noop");
    expect(await keyword(A_NUM, c.e164, "stop")).toBe("recorded");
    expect(await keyword(A_NUM, c.e164, "start", sid1)).toBe("duplicate");
    expect(await verdict(S, c.e164, "appointment_reminders", A_NUM)).toEqual({ ok: false, reason: "stopped" });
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
describe("the owner's rulings of 4 Dec 2026 (second round)", () => {
  const providerStop = (sender: string | null, phone: string) =>
    adminQuery(`select public.record_sms_provider_stop($1, $2) as r`, [sender, phone]).then((r) => String(r.rows[0]!.r));
  it("Twilio 21610 is a STOP on that sender, idempotently; it blocks that sender only; a START to that sender lifts it", async () => {
    const c = await client(S);
    await consent(S, c.id);
    expect(await providerStop(A_NUM, c.e164)).toBe("recorded");
    expect(await providerStop(A_NUM, c.e164)).toBe("already_stopped");
    const n = await adminQuery(`select count(*)::int n from public.sms_keyword_events where phone_e164 = $1 and source = 'provider_21610'`, [c.e164]);
    expect(n.rows[0]!.n).toBe(1);
    expect(await verdict(S, c.e164, "appointment_reminders", A_NUM)).toEqual({ ok: false, reason: "stopped" });
    expect(await verdict(S, c.e164, "appointment_reminders", B_NUM)).toEqual({ ok: true });
    expect(await keyword(A_NUM, c.e164, "start")).toBe("restored");
    expect(await verdict(S, c.e164, "appointment_reminders", A_NUM)).toEqual({ ok: true });
    expect(await providerStop(A_NUM, "abc")).toBe("nothing_to_stop");
  });
  it("21610 -> fresh (verified) consent -> 21610 again: no consent lifts the provider STOP, so the writer adds nothing", async () => {
    const c = await client(S);
    expect(await providerStop(null, c.e164)).toBe("recorded");
    expect(await verdict(S, c.e164, "appointment_reminders", A_NUM)).toEqual({ ok: false, reason: "stopped" });
    await consent(S, c.id);
    expect(await verdict(S, c.e164, "appointment_reminders", A_NUM)).toEqual({ ok: false, reason: "stopped" });
    expect(await providerStop(null, c.e164)).toBe("already_stopped");
    await verifiedConsent(S, c.id, c.e164, "appointment_reminders");
    expect(await verdict(S, c.e164, "appointment_reminders", A_NUM)).toEqual({ ok: false, reason: "stopped" });
    expect(await providerStop(null, c.e164)).toBe("already_stopped");
    const n = await adminQuery(`select count(*)::int n from public.sms_keyword_events where phone_e164 = $1 and source = 'provider_21610'`, [c.e164]);
    expect(n.rows[0]!.n).toBe(1);
  });
  it("a row stamp is the STOP's own time cut to milliseconds: that STOP explains it, and a stamp no STOP explains stands after any START", async () => {
    const c = await client(S);
    await consent(S, c.id);
    const sid = `SM${randomUUID().replace(/-/g, "")}`;
    await keyword(A_NUM, c.e164, "stop", sid);
    const occurred = ((await adminQuery(`select public.sms_stop_event_state($1) as s`, [sid])).rows[0]!.s as { occurred_at: string }).occurred_at;
    const stamp = new Date(occurred).toISOString();
    await keyword(B_NUM, c.e164, "stop");
    const read = async (rowStopAt: string) =>
      parseSmsPermissionFacts((await adminQuery(`select public.sms_send_permission_facts($1, $2, $3) as f`, [S.studioId, c.e164, rowStopAt])).rows[0]!.f)!;
    expect((await read(stamp)).stampExplained).toBe(true);
    const lost = new Date(Date.parse(stamp) - 60_000).toISOString();
    expect((await read(lost)).stampExplained).toBe(false);
    await keyword(A_NUM, c.e164, "start");
    await keyword(B_NUM, c.e164, "start");
    expect(smsSendVerdict(await read(stamp), { purpose: "appointment_reminders", sender: A_NUM, rowStopAt: stamp })).toEqual({ ok: true });
    expect(smsSendVerdict(await read(lost), { purpose: "appointment_reminders", sender: B_NUM, rowStopAt: lost })).toEqual({ ok: false, reason: "stopped" });
  });
  it("sms_stop_event_state: the STOP's own time; lifted only by a later START on the same sender", async () => {
    const c = await client(S);
    const sid = `SM${randomUUID().replace(/-/g, "")}`;
    await keyword(A_NUM, c.e164, "stop", sid);
    const state = async () => (await adminQuery(`select public.sms_stop_event_state($1) as s`, [sid])).rows[0]!.s as { occurred_at: string; lifted: boolean };
    const first = await state();
    expect(first.lifted).toBe(false);
    await keyword(B_NUM, c.e164, "start");
    expect((await state()).lifted).toBe(false);
    await keyword(A_NUM, c.e164, "start");
    const after = await state();
    expect(after.lifted).toBe(true);
    expect(after.occurred_at).toBe(first.occurred_at);
    expect((await adminQuery(`select public.sms_stop_event_state('SMnone') as s`)).rows[0]!.s).toBeNull();
  });
  it("owner decision, 7 Dec: a legacy (unknown-sender) STOP stays suppressed until its scope is resolved: no START, no unverified and no VERIFIED consent lifts it", async () => {
    const c = await client(S);
    const sameAtT = await client(T);
    await adminQuery(`update public.clients set phone = $2 where id = $1`, [sameAtT.id, c.e164]);
    await consent(S, c.id);
    await consent(T, sameAtT.id);
    await keyword("unusable", c.e164, "stop");
    expect(await keyword(A_NUM, c.e164, "start")).toBe("noop");
    expect(await verdict(S, c.e164, "appointment_reminders", A_NUM)).toEqual({ ok: false, reason: "stopped" });
    await consent(S, c.id);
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
    await adminQuery(
      `insert into public.sms_keyword_events (sender_e164, phone_e164, kind, source, occurred_at) values ($1, $2, 'stop', 'twilio_inbound', $3)`,
      [A_NUM, c.e164, at],
    );
    expect(await verdict(S, c.e164, "appointment_reminders", A_NUM)).toEqual({ ok: false, reason: "stopped" });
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
describe("a row-only consent the 0409 carry-over did not cover (one written after apply) is not sendable, and its rows are left as they were", () => {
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
    const untouched = await adminQuery(`select count(*)::int n from public.clients where id = any($1) and sms_consent_at is not null`, [
      legacy.map((c) => c.id),
    ]);
    expect(untouched.rows[0]!.n).toBe(3);
  });
});
describe("0410's one-time backfill: one STOP per stamp time, so a later START can explain every stamp", () => {
  const UP = readFileSync("supabase/migrations/0410_sms_stop_start_ledger.sql", "utf8");
  const start = UP.indexOf("insert into public.sms_keyword_events (sender_e164, phone_e164, kind, source, message_sid, occurred_at)\nselect null");
  const BACKFILL = UP.slice(start, UP.indexOf(";\n", start) + 1);
  it("two rows with the same number stamped at different times get two backfilled STOPs, oldest first, and a rerun adds none", async () => {
    expect(start).toBeGreaterThan(0);
    const ROLLBACK = new Error("rollback");
    await expect(
      adminTx(async (q) => {
        const tail = String(Math.floor(Math.random() * 1e7)).padStart(7, "0");
        const phone = `(604) ${tail.slice(0, 3)}-${tail.slice(3)}`;
        const e164 = `+1604${tail}`;
        const older = "2026-10-01T09:00:00.111Z";
        const newer = "2026-10-05T09:00:00.222Z";
        for (const [studio, at] of [[S, newer], [T, older]] as const) {
          await q(
            `insert into public.clients (id, studio_id, name, phone, sms_opted_out_at, sms_opt_out_source) values ($1, $2, 'Backfill client', $3, $4, 'twilio_stop')`,
            [randomUUID(), studio.studioId, phone, at],
          );
        }
        await q(BACKFILL);
        await q(BACKFILL);
        const rows = (
          await q(`select occurred_at from public.sms_keyword_events where phone_e164 = $1 and source = 'legacy_row_opt_out' order by seq`, [e164])
        ).rows.map((r) => new Date(r.occurred_at as string).toISOString());
        expect(rows).toEqual([older, newer]);
        throw ROLLBACK;
      }),
    ).rejects.toBe(ROLLBACK);
  });
  const checkAt = UP.indexOf("  select count(distinct", UP.lastIndexOf("do $$", UP.indexOf("0410 self-check: backfill row count")));
  const checkEnd = UP.indexOf("  end if;", UP.indexOf("0410 self-check: backfill row count")) + "  end if;".length;
  const SELF_CHECK = `do $$\ndeclare\n  v_expected bigint;\nbegin\n${UP.slice(checkAt, checkEnd)}\nend $$;`;
  it("the in-file self-check accepts that backfill: one number stamped at two times passes the apply", async () => {
    expect(checkAt).toBeGreaterThan(0);
    const ROLLBACK = new Error("rollback");
    await expect(
      adminTx(async (q) => {
        const tail = String(Math.floor(Math.random() * 1e7)).padStart(7, "0");
        const phone = `(604) ${tail.slice(0, 3)}-${tail.slice(3)}`;
        for (const [studio, at] of [[S, "2026-10-05T09:00:00.222Z"], [T, "2026-10-01T09:00:00.111Z"]] as const) {
          await q(
            `insert into public.clients (id, studio_id, name, phone, sms_opted_out_at, sms_opt_out_source) values ($1, $2, 'Self-check client', $3, $4, 'twilio_stop')`,
            [randomUUID(), studio.studioId, phone, at],
          );
        }
        await q(BACKFILL);
        await q(SELF_CHECK);
        throw ROLLBACK;
      }),
    ).rejects.toBe(ROLLBACK);
  });
});

describe("STOP holds: a STOP the ledger could not record still blocks, and a START lifts it once a retry records it", () => {
  const sid = () => `SM${randomUUID().replace(/-/g, "")}`;
  const hold = (messageSid: string | null, heldAt: string, clientIds: string[], entryIds: string[] = []) =>
    adminQuery(`select public.record_sms_stop_holds($1, $2, $3::uuid[], $4::uuid[]) as n`, [messageSid, heldAt, clientIds, entryIds]).then((r) =>
      Number(r.rows[0]!.n),
    );
  const stamp = (clientId: string, at: string) =>
    adminQuery(`update public.clients set sms_opted_out_at = $2, sms_opt_out_source = 'twilio_stop' where id = $1 and sms_opted_out_at is null`, [
      clientId,
      at,
    ]);
  const facts = async (studio: SeededStudio | null, phone: string, rowStopAt: string | null) =>
    parseSmsPermissionFacts(
      (await adminQuery(`select public.sms_send_permission_facts($1, $2, $3) as f`, [studio?.studioId ?? null, phone, rowStopAt])).rows[0]!.f,
    )!;
  const send = async (c: { e164: string }, rowStopAt: string | null, sender = A_NUM) =>
    smsSendVerdict(await facts(S, c.e164, rowStopAt), { purpose: "appointment_reminders", sender, rowStopAt });
  const stopTime = async (messageSid: string) =>
    new Date(((await adminQuery(`select public.sms_stop_event_state($1) as s`, [messageSid])).rows[0]!.s as { occurred_at: string }).occurred_at).toISOString();
  async function entry(studio: SeededStudio, phone: string): Promise<string> {
    const id = randomUUID();
    await adminTx(async (q) => {
      await q(`set local session_replication_role = replica`);
      await q(
        `insert into public.new_client_waitlist_entries (id, studio_id, name, email, phone, status, source, joined_at, joined_at_provenance)
         values ($1, $2, 'Hold Row', $3, $4, 'waiting', 'public_booking', now(), 'form')`,
        [id, studio.studioId, `hold-${id.slice(0, 8)}@harness.local`, phone],
      );
    });
    return id;
  }

  it("(a) STOP, START, then a STOP whose ledger write fails on every attempt: the held number is refused on every sender, and START cannot lift it", async () => {
    const c = await client(S);
    await consent(S, c.id);
    const stop1 = sid();
    await keyword(A_NUM, c.e164, "stop", stop1);
    const stamp1 = await stopTime(stop1);
    await stamp(c.id, stamp1);
    await keyword(A_NUM, c.e164, "start");
    expect(await send(c, stamp1)).toEqual({ ok: true });

    const stop2 = sid();
    const holdTime = new Date().toISOString();
    expect(await hold(stop2, holdTime, [c.id])).toBe(1);
    expect(await hold(stop2, holdTime, [c.id])).toBe(0);
    expect(await send(c, stamp1)).toEqual({ ok: false, reason: "stopped" });
    expect(await send(c, stamp1, B_NUM)).toEqual({ ok: false, reason: "stopped" });
    expect(await keyword(A_NUM, c.e164, "start")).toBe("noop");
    expect(await send(c, stamp1)).toEqual({ ok: false, reason: "stopped" });
    const waitlistSend = await facts(null, c.e164, null);
    expect(waitlistSend.keywords.some((k) => k.sender === null && k.stopStands === true)).toBe(true);
  });

  it("(a) a waitlist-only number with an older lifted stamp is held the same way", async () => {
    const phone = (await client(T)).e164;
    const e = await entry(T, phone);
    expect(await hold(sid(), new Date().toISOString(), [], [e])).toBe(1);
    expect((await facts(null, phone, null)).keywords.filter((k) => k.sender === null && k.stopStands === true)).toHaveLength(1);
  });

  it("(b) the first STOP's ledger write fails (row stamped at the request time and held), the retry records it, then START: allowed", async () => {
    const c = await client(S);
    await consent(S, c.id);
    const stop = sid();
    const requestTime = new Date(Date.now() - 5_000).toISOString();
    await hold(stop, requestTime, [c.id]);
    await stamp(c.id, requestTime);
    expect(await send(c, requestTime)).toEqual({ ok: false, reason: "stopped" });
    expect(await keyword(A_NUM, c.e164, "stop", stop)).toBe("recorded");
    expect(await send(c, requestTime)).toEqual({ ok: false, reason: "stopped" });
    expect(await keyword(A_NUM, c.e164, "start")).toBe("restored");
    expect(await send(c, requestTime)).toEqual({ ok: true });
  });

  it("HON-257 keeps an unlinked stamp stopped when both the first ledger write and its hold were lost", async () => {
    const c = await client(S);
    await consent(S, c.id);
    const stop = sid();
    const original = new Date(Date.now() - 10_000).toISOString();
    await stamp(c.id, original);
    expect(await keyword(A_NUM, c.e164, "stop", stop)).toBe("recorded");
    const retry = await stopTime(stop);
    expect(retry).not.toBe(original);
    await stamp(c.id, retry);
    expect(await keyword(A_NUM, c.e164, "start")).toBe("restored");
    expect(await keyword(A_NUM, c.e164, "stop", stop)).toBe("duplicate");
    const row = await adminQuery(
      `select sms_opted_out_at = $2::timestamptz as original, sms_opt_out_source from public.clients where id = $1`,
      [c.id, original],
    );
    expect(row.rows[0]).toEqual({ original: true, sms_opt_out_source: "twilio_stop" });
    expect((await facts(S, c.e164, original)).stampExplained).toBe(false);
    expect(await send(c, original)).toEqual({ ok: false, reason: "stopped" });
    expect(await send(c, original, B_NUM)).toEqual({ ok: false, reason: "stopped" });
    expect((await facts(S, c.e164, retry)).stampExplained).toBe(true);
  });

  it("keeps the stamp from a later failed attempt and preserves each sender's own STOP and START", async () => {
    const c = await client(S);
    const entryId = await entry(S, c.e164);
    await consent(S, c.id);
    const stop = sid();
    const firstHoldAt = new Date(Date.now() - 10_000).toISOString();
    const retryStampAt = new Date(Date.now() - 5_000).toISOString();
    // The first attempt holds the rows, but its client update fails.
    expect(await hold(stop, firstHoldAt, [c.id], [entryId])).toBe(2);
    // The ledger still fails on the retry. This time the client update succeeds.
    await stamp(c.id, retryStampAt);
    expect(await hold(stop, retryStampAt, [c.id], [entryId])).toBe(2);
    expect(await hold(stop, retryStampAt, [c.id], [entryId])).toBe(0);
    expect((await facts(null, c.e164, null)).keywords.filter((k) => k.sender === null && k.stopStands === true)).toHaveLength(1);
    expect(await send(c, retryStampAt)).toEqual({ ok: false, reason: "stopped" });
    expect(await send(c, retryStampAt, B_NUM)).toEqual({ ok: false, reason: "stopped" });
    expect(await keyword(A_NUM, c.e164, "stop", stop)).toBe("recorded");
    const recorded = await facts(S, c.e164, retryStampAt);
    expect(recorded.keywords).toContainEqual(expect.objectContaining({ sender: A_NUM, stopStands: true }));
    expect(rowStopStands(recorded.keywords, A_NUM, retryStampAt, recorded.stampExplained)).toBe(false);
    expect(await send(c, retryStampAt)).toEqual({ ok: false, reason: "stopped" });
    expect(await send(c, retryStampAt, B_NUM)).toEqual({ ok: true });
    const unrelatedStampAt = new Date(Date.parse(retryStampAt) + 1).toISOString();
    expect(await send(c, unrelatedStampAt, B_NUM)).toEqual({ ok: false, reason: "stopped" });
    expect(await keyword(B_NUM, c.e164, "stop")).toBe("recorded");
    expect(await send(c, retryStampAt, B_NUM)).toEqual({ ok: false, reason: "stopped" });
    expect(await keyword(A_NUM, c.e164, "start")).toBe("restored");
    expect(await send(c, retryStampAt)).toEqual({ ok: true });
    expect(await send(c, retryStampAt, B_NUM)).toEqual({ ok: false, reason: "stopped" });
    expect(await keyword(B_NUM, c.e164, "start")).toBe("restored");
    expect(await send(c, retryStampAt, B_NUM)).toEqual({ ok: true });
  });

  it("(b) STOP, START, a STOP whose first write fails and is held, its retry recorded, then START: allowed again", async () => {
    const c = await client(S);
    await consent(S, c.id);
    const stop1 = sid();
    await keyword(A_NUM, c.e164, "stop", stop1);
    const stamp1 = await stopTime(stop1);
    await stamp(c.id, stamp1);
    await keyword(A_NUM, c.e164, "start");
    const stop2 = sid();
    await hold(stop2, new Date().toISOString(), [c.id]);
    expect(await keyword(A_NUM, c.e164, "stop", stop2)).toBe("recorded");
    expect(await send(c, stamp1)).toEqual({ ok: false, reason: "stopped" });
    expect(await keyword(A_NUM, c.e164, "start")).toBe("restored");
    expect(await send(c, stamp1)).toEqual({ ok: true });
  });

  it("(d) a hold with no MessageSid never releases: no later STOP or START lifts it", async () => {
    const c = await client(S);
    await consent(S, c.id);
    await hold(null, new Date().toISOString(), [c.id]);
    await keyword(A_NUM, c.e164, "stop", null);
    await keyword(A_NUM, c.e164, "start");
    expect(await send(c, null)).toEqual({ ok: false, reason: "stopped" });
  });

  it("(e) erasure: deleting the client or the waitlist entry deletes its holds", async () => {
    const c = await client(S);
    const e = await entry(S, c.e164);
    expect(await hold(sid(), new Date().toISOString(), [c.id], [e])).toBe(2);
    await adminQuery(`delete from public.clients where id = $1`, [c.id]);
    await adminQuery(`delete from public.new_client_waitlist_entries where id = $1`, [e]);
    expect((await adminQuery(`select count(*)::int n from public.sms_stop_holds where client_id = $1 or entry_id = $2`, [c.id, e])).rows[0]!.n).toBe(0);
  });

  it("(f) a hold is never edited, and the writer refuses a missing time or a malformed MessageSid", async () => {
    const c = await client(S);
    await hold(sid(), new Date().toISOString(), [c.id]);
    await expect(adminQuery(`update public.sms_stop_holds set held_at = now() where client_id = $1`, [c.id])).rejects.toMatchObject({ code: "23514" });
    await expect(hold(sid(), null as unknown as string, [c.id])).rejects.toMatchObject({ code: "22023" });
    await expect(hold("not a sid!", new Date().toISOString(), [c.id])).rejects.toMatchObject({ code: "22023" });
  });
});
