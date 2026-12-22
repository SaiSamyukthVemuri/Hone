import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminQuery, adminTx, asRole, closePool, seedStudio, type SeededStudio, type UserQuery } from "./helpers/harness";
import { randomNanpTestNumber } from "../../e2e/helpers/nanp-test-number";
import { PICKER_CONSENT_VERSION_TOLL_FREE, pickerConsentFor } from "@/lib/sms/sender-picker-copy";
const asService = <T>(fn: (q: UserQuery) => Promise<T>): Promise<T> =>
  adminTx(async (q) => {
    await q("set local role service_role");
    return fn(q);
  });
const V = "sms_sender_owner_consent_v2";
const T1 = "Send one test text from this number to the mobile number I entered, which is my own. Message and data rates may apply.";
const T2 = "My studio is the sender of these texts.";
const FN = "public.record_studio_sms_sender_owner_consent($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)";
let S: SeededStudio;
let other: SeededStudio;
let staffUserId: string;
const record = (
  studio: string,
  user: string,
  over: { a1?: boolean | null; a2?: boolean | null; action?: string; version?: string; name?: string; contact?: string } = {},
) =>
  asService((q) =>
    q(`select * from ${FN}`, [
      studio, user, over.version ?? V, T1, T2,
      over.a1 === undefined ? true : over.a1, over.a2 === undefined ? true : over.a2, over.action ?? "select",
      over.name ?? "Willow Studio", over.contact ?? "help@willow.example",
    ]),
  ).then((r) => r.rows[0] as { result: string; consent_id: string | null });
const rows = async (studio: string) =>
  (await adminQuery(`select * from public.studio_sms_sender_owner_consents where studio_id = $1 order by consented_at`, [studio])).rows;
beforeAll(async () => {
  S = await seedStudio("hon93-owner-consent");
  other = await seedStudio("hon93-owner-consent-other");
  staffUserId = randomUUID();
  await adminQuery(`insert into auth.users (id, email) values ($1, $2)`, [staffUserId, `staff-${staffUserId.slice(0, 8)}@harness.local`]);
  await adminQuery(
    `insert into public.practitioners (id, studio_id, user_id, display_name, email, role, active) values ($1, $2, $3, 'Staff', $4, 'practitioner', true)`,
    [randomUUID(), S.studioId, staffUserId, `staff-${staffUserId.slice(0, 8)}@harness.local`],
  );
});
afterAll(async () => {
  await adminQuery(`delete from public.studios where id = any($1::uuid[])`, [[S.studioId, other.studioId]]).catch(() => {});
  await closePool();
});
describe("the one writer", () => {
  it("records an active owner's acceptance of both statements, with the exact text, version, choices and action, and no phone", async () => {
    const out = await record(S.studioId, S.userId);
    expect(out.result).toBe("recorded");
    const [row] = await rows(S.studioId);
    expect(row).toMatchObject({
      id: out.consent_id,
      studio_id: S.studioId,
      owner_user_id: S.userId,
      consent_version: V,
      text_test_text: T1,
      text_clients_opt_in: T2,
      accepted_test_text: true,
      accepted_clients_opt_in: true,
      action: "select",
    });
    expect(row.consented_at).toBeInstanceOf(Date);
    expect(Object.keys(row).filter((k) => /phone|e164|destination/i.test(k))).toEqual([]);
  });
  it("HON-250: a toll-free consent round-trips with its version and exact wording, distinct from a v2 consent on the same studio", async () => {
    const T = await seedStudio("hon250-owner-consent-v3");
    try {
      const write = (tollFree: boolean) => {
        const { version, wording } = pickerConsentFor(tollFree);
        return asService((q) =>
          q(`select * from ${FN}`, [T.studioId, T.userId, version, wording.testText, wording.clientsOptIn, true, true, tollFree ? "connect" : "select", "Other Studio", "help@other.example"]),
        ).then((r) => r.rows[0] as { result: string; consent_id: string | null });
      };
      const v2 = await write(false);
      const v3 = await write(true);
      expect([v2.result, v3.result]).toEqual(["recorded", "recorded"]);
      const byId = new Map((await rows(T.studioId)).map((r) => [r.id, r]));
      for (const [id, tollFree] of [[v2.consent_id, false], [v3.consent_id, true]] as const) {
        const { version, wording } = pickerConsentFor(tollFree);
        expect(byId.get(id)).toMatchObject({
          consent_version: version,
          text_test_text: wording.testText,
          text_clients_opt_in: wording.clientsOptIn,
          accepted_test_text: true,
          accepted_clients_opt_in: true,
        });
      }
      expect(byId.get(v3.consent_id)!.consent_version).toBe(PICKER_CONSENT_VERSION_TOLL_FREE);
      expect(byId.get(v3.consent_id)!.text_test_text).not.toBe(byId.get(v2.consent_id)!.text_test_text);
    } finally {
      await adminQuery(`delete from public.studios where id = $1`, [T.studioId]);
    }
  });
  it("refuses a member who is not the owner, and an owner of another studio", async () => {
    expect((await record(S.studioId, staffUserId)).result).toBe("not_owner");
    expect((await record(S.studioId, other.userId)).result).toBe("not_owner");
  });
  it("refuses unless both statements were accepted", async () => {
    expect((await record(S.studioId, S.userId, { a1: false })).result).toBe("not_accepted");
    expect((await record(S.studioId, S.userId, { a2: null })).result).toBe("not_accepted");
  });
  it("refuses malformed input", async () => {
    expect((await record(S.studioId, S.userId, { action: "buy" })).result).toBe("invalid_input");
    expect((await record(S.studioId, S.userId, { version: "v2" })).result).toBe("invalid_input");
    expect(await rows(S.studioId)).toHaveLength(1);
  });
});
describe("access", () => {
  it("anon and authenticated cannot execute the writer; service_role can", async () => {
    for (const role of ["anon", "authenticated"] as const) {
      await expect(asRole(role, (q) => q(`select * from ${FN}`, [S.studioId, S.userId, V, T1, T2, true, true, "select", "Willow Studio", "help@willow.example"]))).rejects.toMatchObject({ code: "42501" });
    }
  });
  it("no API role can read or write the table, service_role included", async () => {
    for (const role of ["anon", "authenticated", "service_role"] as const) {
      await expect(asRole(role, (q) => q(`select 1 from public.studio_sms_sender_owner_consents`))).rejects.toMatchObject({ code: "42501" });
      await expect(
        asRole(role, (q) => q(`insert into public.studio_sms_sender_owner_consents (studio_id, owner_user_id, consent_version, text_test_text, text_clients_opt_in, accepted_test_text, accepted_clients_opt_in, action) values ($1, $2, $3, 'a', 'b', true, true, 'select')`, [S.studioId, S.userId, V])),
      ).rejects.toMatchObject({ code: "42501" });
    }
  });
});
describe("append-only", () => {
  it("update, delete and truncate are refused while the studio exists", async () => {
    await expect(adminQuery(`update public.studio_sms_sender_owner_consents set action = 'connect' where studio_id = $1`, [S.studioId])).rejects.toMatchObject({ code: "23514" });
    await expect(adminQuery(`delete from public.studio_sms_sender_owner_consents where studio_id = $1`, [S.studioId])).rejects.toMatchObject({ code: "23514" });
    await expect(adminQuery(`truncate public.studio_sms_sender_owner_consents`)).rejects.toMatchObject({ code: "0A000" });
    await expect(adminQuery(`truncate public.studio_sms_sender_owner_consents cascade`)).rejects.toMatchObject({ code: "23514" });
    expect(await rows(S.studioId)).toHaveLength(1);
  });
  it("deleting the studio removes its consent rows (the one allowed delete)", async () => {
    expect((await record(other.studioId, other.userId, { action: "connect" })).result).toBe("recorded");
    await adminQuery(`delete from public.studios where id = $1`, [other.studioId]);
    expect(await rows(other.studioId)).toEqual([]);
  });
});
describe("the test-number verification commands", () => {
  const h = (c: string) => c.repeat(64);
  const START = "public.start_studio_sms_test_verification($1, $2, $3, $4)";
  const PENDING = "public.pending_studio_sms_test_verification($1, $2, $3, $4)";
  const APPROVE = "public.approve_studio_sms_test_verification($1, $2, $3, $4)";
  const CONSUME = "public.consume_studio_sms_test_verification($1, $2, $3, $4)";
  const start = (studio: string, user: string, phone: string) =>
    asService((q) => q(`select * from ${START}`, [studio, user, phone, "k1"])).then((r) => r.rows[0] as { result: string; verification_id: string | null });
  const one = (fn: string) => (id: string, studio: string, user: string, phone: string) =>
    asService((q) => q(`select * from ${fn}`, [id, studio, user, phone])).then((r) => (r.rows[0] as { result: string }).result);
  const pending = one(PENDING);
  const approve = one(APPROVE);
  const consume = one(CONSUME);
  const reset = () => adminQuery(`delete from public.studio_sms_sender_test_verifications where studio_id = any($1::uuid[])`, [[S.studioId, other.studioId]]);
  it("start -> pending -> approve -> consume once, for the same number only; no code column", async () => {
    await reset();
    const s = await start(S.studioId, S.userId, h("a"));
    expect(s.result).toBe("started");
    const [row] = (await adminQuery(`select * from public.studio_sms_sender_test_verifications where id = $1`, [s.verification_id])).rows;
    expect(Object.keys(row).filter((k) => /phone|code|attempt/.test(k))).toEqual(["phone_hash"]);
    expect(row.expires_at.getTime() - row.created_at.getTime()).toBe(600_000);
    const id = s.verification_id!;
    expect(await pending(id, S.studioId, S.userId, h("a"))).toBe("pending");
    expect(await pending(id, S.studioId, S.userId, h("b"))).toBe("not_found");
    expect(await consume(id, S.studioId, S.userId, h("a"))).toBe("not_verified");
    expect(await approve(id, S.studioId, S.userId, h("b"))).toBe("not_found");
    expect(await approve(id, S.studioId, S.userId, h("a"))).toBe("verified");
    expect(await consume(id, S.studioId, S.userId, h("b"))).toBe("not_verified");
    expect(await consume(id, S.studioId, S.userId, h("a"))).toBe("consumed");
    expect(await consume(id, S.studioId, S.userId, h("a"))).toBe("not_verified");
    expect(await pending(id, S.studioId, S.userId, h("a"))).toBe("not_found");
  });
  it("refuses a non-owner and bad input", async () => {
    await reset();
    expect((await start(S.studioId, staffUserId, h("a"))).result).toBe("not_owner");
    expect((await start(other.studioId, S.userId, h("a"))).result).toBe("not_owner");
    expect((await start(S.studioId, S.userId, "+14165559999")).result).toBe("invalid_input");
  });
  it("expires after ten minutes, and rate-limits per number (3) and per studio (5) in the hour", async () => {
    await reset();
    const s = await start(S.studioId, S.userId, h("a"));
    await adminQuery(`update public.studio_sms_sender_test_verifications set created_at = created_at - interval '11 minutes', expires_at = expires_at - interval '11 minutes' where id = $1`, [s.verification_id]);
    expect(await pending(s.verification_id!, S.studioId, S.userId, h("a"))).toBe("expired");
    expect(await approve(s.verification_id!, S.studioId, S.userId, h("a"))).toBe("expired");
    expect((await start(S.studioId, S.userId, h("a"))).result).toBe("started");
    expect((await start(S.studioId, S.userId, h("a"))).result).toBe("started");
    expect((await start(S.studioId, S.userId, h("a"))).result).toBe("rate_limited_number");
    expect((await start(S.studioId, S.userId, h("b"))).result).toBe("started");
    expect((await start(S.studioId, S.userId, h("e"))).result).toBe("started");
    expect((await start(S.studioId, S.userId, h("f"))).result).toBe("rate_limited_studio");
    await adminQuery(`update public.studio_sms_sender_test_verifications set created_at = created_at - interval '61 minutes', expires_at = expires_at - interval '61 minutes' where studio_id = $1`, [S.studioId]);
    expect((await start(S.studioId, S.userId, h("a"))).result).toBe("started");
    expect((await adminQuery(`select count(*)::int as n from public.studio_sms_sender_test_verifications where studio_id = $1`, [S.studioId])).rows[0].n).toBe(1);
  });
  it("the clock purge deletes rows an hour past their start, keeps newer ones, returns a count, and is service_role only", async () => {
    await reset();
    const old = await start(S.studioId, S.userId, h("a"));
    const fresh = await start(S.studioId, S.userId, h("b"));
    await adminQuery(`update public.studio_sms_sender_test_verifications set created_at = created_at - interval '61 minutes', expires_at = expires_at - interval '61 minutes' where id = $1`, [old.verification_id]);
    const n = await asService((q) => q(`select public.purge_expired_studio_sms_test_verifications() as n`)).then((r) => r.rows[0].n);
    expect(n).toBeGreaterThanOrEqual(1);
    const left = (await adminQuery(`select id from public.studio_sms_sender_test_verifications where studio_id = $1`, [S.studioId])).rows.map((r) => r.id);
    expect(left).toEqual([fresh.verification_id]);
    for (const role of ["anon", "authenticated"] as const) {
      await expect(asRole(role, (q) => q(`select public.purge_expired_studio_sms_test_verifications()`))).rejects.toMatchObject({ code: "42501" });
    }
  });
  it("no API role reaches the table or the commands", async () => {
    for (const role of ["anon", "authenticated"] as const) {
      await expect(asRole(role, (q) => q(`select * from public.studio_sms_sender_test_verifications`))).rejects.toMatchObject({ code: "42501" });
      await expect(asRole(role, (q) => q(`select * from ${START}`, [S.studioId, S.userId, h("a"), "k1"]))).rejects.toMatchObject({ code: "42501" });
    }
    await expect(asService((q) => q(`select * from public.studio_sms_sender_test_verifications`))).rejects.toMatchObject({ code: "42501" });
  });
});
describe("the confirmed texting name and HELP contact", () => {
  const identity = async (studio: string) =>
    (await adminQuery(`select * from public.studio_sms_identities where studio_id = $1`, [studio])).rows[0];
  it("the writer records them on the consent row and makes them the studio's current ones, with who and when", async () => {
    const out = await record(S.studioId, S.userId, { name: "Willow", contact: "+14165550100" });
    expect(out.result).toBe("recorded");
    const consent = (await adminQuery(`select * from public.studio_sms_sender_owner_consents where id = $1`, [out.consent_id])).rows[0];
    expect(consent).toMatchObject({ sms_display_name: "Willow", help_contact: "+14165550100" });
    expect(await identity(S.studioId)).toMatchObject({
      sms_display_name: "Willow",
      sms_help_contact: "+14165550100",
      sms_help_contact_confirmed_by: S.userId,
      sms_help_contact_confirmed_at: consent.consented_at,
      consent_id: out.consent_id,
    });
    const again = await record(S.studioId, S.userId, { name: "Willow Spa", contact: "help@willow.example" });
    expect((await identity(S.studioId)).consent_id).toBe(again.consent_id);
    expect((await identity(S.studioId)).sms_help_contact).toBe("help@willow.example");
  });
  it.each([
    ["an untrimmed name", { name: " Willow" }],
    ["a long name", { name: "x".repeat(31) }],
    ["a contact that is neither email nor E.164", { contact: "front desk" }],
    ["an upper-case email (the app lower-cases)", { contact: "Help@Willow.example" }],
  ])("%s is invalid_input and writes nothing", async (_n, over) => {
    const before = await identity(other.studioId);
    expect((await record(other.studioId, other.userId, over)).result).toBe("invalid_input");
    expect(await identity(other.studioId)).toEqual(before);
  });
  it("a non-owner sets nothing", async () => {
    const before = await identity(S.studioId);
    expect((await record(S.studioId, staffUserId, { name: "Hijack", contact: "x@evil.example" })).result).toBe("not_owner");
    expect(await identity(S.studioId)).toEqual(before);
  });
  it("service_role may only read it; no API role reads or writes it", async () => {
    await expect(asService((q) => q(`select sms_help_contact from public.studio_sms_identities where studio_id = $1`, [S.studioId]))).resolves.toBeTruthy();
    await expect(asService((q) => q(`update public.studio_sms_identities set sms_help_contact = 'x@y.zz'`))).rejects.toMatchObject({ code: "42501" });
    for (const role of ["anon", "authenticated"] as const) {
      await expect(asRole(role, (q) => q(`select * from public.studio_sms_identities`))).rejects.toMatchObject({ code: "42501" });
    }
  });
});
describe("0429 sms_help_studio_for_number (HELP) reads the confirmed identity", () => {
  const hex = () => randomUUID().replace(/-/g, "");
  async function activeSender(studio: SeededStudio): Promise<string> {
    const phone = randomNanpTestNumber("555");
    await adminQuery(
      `insert into public.studio_sms_senders
         (studio_id, provider, status, country,
          claimed_phone_number, phone_number, phone_number_sid, messaging_service_sid,
          provisioning_claim_key, provisioning_claim_at, provisioning_claim_by_practitioner_id,
          provisioning_lease_generation, provisioned_at, last_test_ok_at)
       values ($1, 'twilio', 'active', 'CA', $2, $2, $3, $4, $5, now(), $6, 1, now(), now())`,
      [studio.studioId, phone, `PN${hex()}`, `MG${hex()}`, `hone-sms-${hex()}`, studio.practitionerId],
    );
    return phone;
  }
  const lookup = (phone: string) =>
    asService((q) => q(`select * from public.sms_help_studio_for_number($1)`, [phone]).then((r) => r.rows));
  it("no confirmed identity: the studio's name only; once confirmed: the confirmed name and contact; still service_role only", async () => {
    const studio = await seedStudio("hon93-help-0429");
    try {
      const phone = await activeSender(studio);
      const name = (await adminQuery(`select name from public.studios where id = $1`, [studio.studioId])).rows[0]!.name;
      expect(await lookup(phone)).toEqual([{ studio_name: name, display_name: null, help_contact: null }]);
      expect((await record(studio.studioId, studio.userId, { name: "Willow", contact: "help@willow.example" })).result).toBe("recorded");
      expect(await lookup(phone)).toEqual([{ studio_name: name, display_name: "Willow", help_contact: "help@willow.example" }]);
      for (const [role, allowed] of [["anon", false], ["authenticated", false], ["service_role", true]] as const) {
        const r = await adminQuery(`select has_function_privilege($1, 'public.sms_help_studio_for_number(text)', 'execute') p`, [role]);
        expect(r.rows[0]!.p, role).toBe(allowed);
      }
    } finally {
      await adminQuery(`delete from public.studio_sms_senders where studio_id = $1`, [studio.studioId]);
      await adminQuery(`delete from public.studios where id = $1`, [studio.studioId]).catch(() => {});
    }
  });
});
