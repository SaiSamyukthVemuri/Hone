import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminQuery, adminTx, asRole, closePool, seedStudio, type SeededStudio } from "./helpers/harness";
import { randomNanpTestNumber } from "../../e2e/helpers/nanp-test-number";
const REC7 = "public.record_sms_consent(uuid, uuid, text, public.sms_consent_purpose[], text, text, text)";
const REC6 = "public.record_sms_consent(uuid, uuid, text, public.sms_consent_purpose[], text, text)";
const FACTS = "public.sms_send_permission_facts(uuid, text, timestamptz, jsonb, text[])";
const BOTH = "{appointment_confirmations,appointment_reminders}";
let S: SeededStudio;
beforeAll(async () => {
  S = await seedStudio("sms-renewal-0426");
});
afterAll(async () => {
  await closePool();
});
async function client(): Promise<{ id: string; e164: string }> {
  const tail = String(Math.floor(Math.random() * 1e7)).padStart(7, "0");
  const area = String(200 + Math.floor(Math.random() * 700));
  const id = randomUUID();
  await adminQuery(`insert into public.clients (id, studio_id, name, phone) values ($1, $2, 'Renewal client', $3)`, [
    id,
    S.studioId,
    `(${area}) ${tail.slice(0, 3)}-${tail.slice(3)}`,
  ]);
  return { id, e164: `+1${area}${tail}` };
}
const record = (c: { id: string; e164: string }, version: string, source: string, purposes = BOTH) =>
  adminQuery(`select public.record_sms_consent($1, $2, $3, $4::public.sms_consent_purpose[], $5, $6, $7) as n`, [
    S.studioId,
    c.id,
    c.e164,
    purposes,
    `wording ${version}`,
    version,
    source,
  ]).then((r) => Number(r.rows[0]!.n));
const facts = (phone: string) =>
  adminQuery(`select public.sms_send_permission_facts($1, $2, null, '[]'::jsonb, '{}'::text[]) as f`, [S.studioId, phone]).then(
    (r) => r.rows[0]!.f as { consents: Array<{ purpose: string; last_version: string }> },
  );
describe("0426 grants and shape", () => {
  it("the 6-argument booking writer stays beside the 7-argument writer; both and the facts reader execute for service_role only", async () => {
    const old = await adminQuery(`select to_regprocedure($1) p`, [REC6]);
    expect(old.rows[0]!.p).not.toBeNull();
    for (const fn of [REC7, REC6, FACTS]) {
      for (const [role, allowed] of [["anon", false], ["authenticated", false], ["service_role", true]] as const) {
        const r = await adminQuery(`select has_function_privilege($1, $2, 'execute') p`, [role, fn]);
        expect(r.rows[0]!.p, `${role} ${fn}`).toBe(allowed);
      }
    }
  });
});
describe("0426 behaviour", () => {
  it("last_version is the version of each purpose's LATEST row", async () => {
    const c = await client();
    expect(await record(c, "appointment_sms_consent_v2", "public_booking")).toBe(2);
    let f = await facts(c.e164);
    expect(f.consents.map((x) => x.last_version)).toEqual(["appointment_sms_consent_v2", "appointment_sms_consent_v2"]);
    expect(await record(c, "appointment_sms_consent_v3", "practitioner_requested", "{appointment_reminders}")).toBe(1);
    f = await facts(c.e164);
    const byPurpose = Object.fromEntries(f.consents.map((x) => [x.purpose, x.last_version]));
    expect(byPurpose).toEqual({ appointment_confirmations: "appointment_sms_consent_v2", appointment_reminders: "appointment_sms_consent_v3" });
  });
  it("a renewal appends: the earlier row keeps its text, version, source and time", async () => {
    const c = await client();
    await record(c, "appointment_sms_consent_v2", "public_booking", "{appointment_reminders}");
    const before = await adminQuery(
      `select id, wording_text, wording_version, source, created_at from public.sms_consent_events where client_id = $1`,
      [c.id],
    );
    await record(c, "appointment_sms_consent_v3", "practitioner_requested", "{appointment_reminders}");
    const after = await adminQuery(
      `select id, wording_text, wording_version, source, created_at from public.sms_consent_events where client_id = $1 and id = $2`,
      [c.id, before.rows[0]!.id],
    );
    expect(after.rows).toEqual(before.rows);
    const n = await adminQuery(`select count(*)::int n from public.sms_consent_events where client_id = $1`, [c.id]);
    expect(n.rows[0]!.n).toBe(2);
  });
  it("the source must be one of the two, and is never defaulted", async () => {
    const c = await client();
    for (const bad of ["practitioner_marked", "", null]) {
      await expect(record(c, "appointment_sms_consent_v3", bad as string)).rejects.toMatchObject({ code: "22023" });
    }
    await expect(
      adminQuery(
        `insert into public.sms_consent_events (studio_id, client_id, phone_e164, purpose, source, wording_text, wording_version)
         values ($1, $2, $3, 'appointment_reminders', 'studio_marked', 'w', 'appointment_sms_consent_v3')`,
        [S.studioId, c.id, c.e164],
      ),
    ).rejects.toMatchObject({ code: "23514" });
  });
  it("a practitioner_requested consent is still bound to the client's own stored number", async () => {
    const c = await client();
    const n = await adminQuery(`select public.record_sms_consent($1, $2, '+16045559999', $3::public.sms_consent_purpose[], 'w', 'appointment_sms_consent_v3', 'practitioner_requested') n`, [
      S.studioId,
      c.id,
      BOTH,
    ]);
    expect(Number(n.rows[0]!.n)).toBe(0);
  });
});
describe("0426 the client's own agreement, by the stored canonical number", () => {
  const agreed = async (phone: string | null) =>
    (await adminQuery(`select public.sms_send_permission_facts($1, $2, null, '[]'::jsonb, '{}'::text[]) as f`, [S.studioId, phone])).rows[0]!.f
      .unworded_consent as boolean;
  async function agreedClient(phone: string, consented: boolean, archived = false): Promise<string> {
    const id = randomUUID();
    await adminQuery(
      `insert into public.clients (id, studio_id, name, phone, sms_consent_at, sms_consent_source, archived_at)
       values ($1, $2, 'Agreed client', $3, case when $4 then now() end, case when $4 then 'public_booking' end, case when $5 then now() end)`,
      [id, S.studioId, phone, consented, archived],
    );
    return id;
  }
  it("is found through every spelling, for an archived client too, and follows a changed number", async () => {
    await agreedClient("(604) 555-0131", true);
    await agreedClient("+16045550131", false);
    await agreedClient("604.555.0132", true, true);
    await agreedClient("604 555 0133", false);
    const moved = await agreedClient("604 555 0134", true);
    for (const spelling of ["+16045550131", "6045550131", "1 (604) 555-0131"]) expect(await agreed(spelling), spelling).toBe(true);
    expect(await agreed("+16045550132")).toBe(true);
    expect(await agreed("+16045550133")).toBe(false);
    expect(await agreed("+16045550134")).toBe(true);
    await adminQuery("update public.clients set phone = '1-604-555-0135' where id = $1", [moved]);
    expect(await agreed("+16045550134")).toBe(false);
    expect(await agreed("+16045550135")).toBe(true);
    for (const none of [null, "", "no number", "+1604", "+16045550139"]) expect(await agreed(none), String(none)).toBe(false);
  });
  it("the stored number is written by the database alone", async () => {
    const id = await agreedClient("604 555 0136", true);
    await expect(adminQuery("update public.clients set sms_phone = '+16045550137' where id = $1", [id])).rejects.toMatchObject({ code: "428C9" });
    await expect(
      adminQuery("insert into public.clients (studio_id, name, phone, sms_phone) values ($1, 'By hand', '604 555 0138', '+16045550137')", [S.studioId]),
    ).rejects.toMatchObject({ code: "428C9" });
  });
  it("answers quickly in a large studio, with and without a client who has the number", () =>
    adminTx(async (query) => {
      await query("set local session_replication_role = replica");
      await query(
        `insert into public.clients (studio_id, name, phone, sms_consent_at, sms_consent_source)
         select $1, 'Large ' || n, '+1555558' || lpad(n::text, 4, '0'), now(), 'public_booking' from generate_series(1, 3000) n`,
        [S.studioId],
      );
      await query("set local session_replication_role = origin");
      await query("set local statement_timeout = '2s'");
      for (const [phone, found] of [["+15555583000", true], ["+15555590001", false]] as const) {
        const r = await query("select public.sms_send_permission_facts($1, $2, null, '[]'::jsonb, '{}'::text[]) as f", [S.studioId, phone]);
        expect(r.rows[0].f.unworded_consent).toBe(found);
      }
      throw new Error("undo");
    }).catch((error: Error) => {
      if (error.message !== "undo") throw error;
    }), 60_000);
});
describe("0426 sms_help_studio_for_number (HELP)", () => {
  const LOOKUP = "public.sms_help_studio_for_number(text)";
  const hex = () => randomUUID().replace(/-/g, "");
  async function sender(studio: SeededStudio, status: "active" | "selecting"): Promise<string> {
    const phone = randomNanpTestNumber("555");
    await adminQuery(
      `insert into public.studio_sms_senders
         (studio_id, provider, status, country,
          claimed_phone_number, phone_number, phone_number_sid, messaging_service_sid,
          provisioning_claim_key, provisioning_claim_at, provisioning_claim_by_practitioner_id,
          provisioning_lease_generation, provisioned_at, last_test_ok_at)
       values ($1, 'twilio', $2, 'CA', $3, $3, $4, $5, $6, now(), $7, 1, now(), now())`,
      [studio.studioId, status, phone, `PN${hex()}`, `MG${hex()}`, `hone-sms-${hex()}`, studio.practitionerId],
    );
    return phone;
  }
  const lookup = (phone: string) =>
    asRole("service_role", (q) => q(`select * from public.sms_help_studio_for_number($1)`, [phone]).then((r) => r.rows));
  it("is executable by service_role only, and service_role still cannot read the senders table itself", async () => {
    for (const [role, allowed] of [["anon", false], ["authenticated", false], ["service_role", true]] as const) {
      const r = await adminQuery(`select has_function_privilege($1, $2, 'execute') p`, [role, LOOKUP]);
      expect(r.rows[0]!.p, role).toBe(allowed);
    }
    const t = await adminQuery(`select has_table_privilege('service_role', 'public.studio_sms_senders', 'select') p`);
    expect(t.rows[0]!.p).toBe(false);
    await expect(asRole("anon", (q) => q(`select * from public.sms_help_studio_for_number('+15550000000')`))).rejects.toMatchObject({ code: "42501" });
  });
  it("under service_role: the studio's name (and nothing else) for its ACTIVE number; non-active, unknown: no row", async () => {
    const named = await seedStudio("sms-help-0426-named");
    const idle = await seedStudio("sms-help-0426-selecting");
    try {
      const active = await sender(named, "active");
      const name = (await adminQuery(`select name from public.studios where id = $1`, [named.studioId])).rows[0]!.name;
      expect(await lookup(active)).toEqual([{ studio_name: name, display_name: null, help_contact: null }]);
      expect(await lookup("+15550000000")).toEqual([]);
      expect(await lookup(await sender(idle, "selecting"))).toEqual([]);
    } finally {
      await adminQuery(`delete from public.studio_sms_senders where studio_id = any($1::uuid[])`, [[named.studioId, idle.studioId]]);
    }
  });
});
