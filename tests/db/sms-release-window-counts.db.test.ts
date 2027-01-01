import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { randomNanpTestNumber } from "../../e2e/helpers/nanp-test-number";
import { adminTx, closePool, seedStudio, type UserQuery } from "./helpers/harness";
import { runbookSql } from "./rehearsal/texting-continuity/runbook-sql";

afterAll(closePool);

const START = new Date("2031-03-03T15:00:00Z").getTime();
const iso = (minutes: number) => new Date(START + minutes * 60_000).toISOString();
const SQL = {
  pause: runbookSql("**Reminders the pause would hold.**", { "pause start": iso(0), "pause end": iso(60) }),
  failed: runbookSql("**Reminders that already failed once.**"),
  stop0458: runbookSql("**What would stop `0458`.**"),
  clients: runbookSql("**Clients who would lose their texts.**"),
};
type Row = Record<string, string | number | null>;
const rows = async (q: UserQuery, sql: string) => (await q(sql)).rows as Row[];
const byKind = (list: Row[], column: string) => Object.fromEntries(list.map((row) => [`${row.channel} ${row.kind}`, Number(row[column] ?? 0)]));
const added = (before: Record<string, number>, after: Record<string, number>) =>
  Object.fromEntries(Object.entries(after).map(([key, n]) => [key, n - (before[key] ?? 0)]).filter(([, n]) => n !== 0));

// Constraint: triggers stay off while seeding, so the rows look as they do before this release.
async function seeded(run: (q: UserQuery, seed: Seed) => Promise<void>) {
  const studio = await seedStudio("window-counts");
  const end = new Error("rollback synthetic fixture");
  await adminTx(async (q) => {
    await q("set local session_replication_role = replica");
    await q(`update public.studios set send_24h_reminders=true, send_2h_reminders=true, send_24h_sms_reminders=true, send_2h_sms_reminders=true where id=$1`, [studio.studioId]);
    const client: Seed["client"] = async (columns = {}) => {
      const row = { id: randomUUID(), studio_id: studio.studioId, name: "Fictional client", phone: randomNanpTestNumber("555"), email: `${randomUUID()}@harness.local`, ...columns };
      const names = Object.keys(row);
      await q(`insert into public.clients (${names.join(",")}) values (${names.map((_, i) => `$${i + 1}`).join(",")})`, Object.values(row));
      return row.id;
    };
    const visit: Seed["visit"] = async (clientId, startsAt, columns = {}) => {
      const row = { id: randomUUID(), studio_id: studio.studioId, client_id: clientId, practitioner_id: studio.practitionerId, starts_at: startsAt,
        ends_at: new Date(new Date(startsAt).getTime() + 300_000).toISOString(), duration_minutes: 5, buffer_minutes_snapshot: 0, blocked_ends_at: new Date(new Date(startsAt).getTime() + 300_000).toISOString(), status: "confirmed", cancellation_token_hash: randomBytes(32).toString("hex"), ...columns };
      const names = Object.keys(row);
      await q(`insert into public.appointments (${names.join(",")}) values (${names.map((_, i) => `$${i + 1}`).join(",")})`, Object.values(row));
    };
    await run(q, { ...studio, client, visit });
    throw end;
  }).catch((error) => { if (error !== end) throw error; });
}
type Seed = {
  studioId: string;
  practitionerId: string;
  client: (columns?: Record<string, unknown>) => Promise<string>;
  visit: (clientId: string, startsAt: string, columns?: Record<string, unknown>) => Promise<void>;
};

describe("the counts an operator runs before the texting release window", () => {
  it("run in a read-only transaction and return only counts", () => seeded(async (q) => {
    await q("set transaction read only");
    const columns = [];
    for (const sql of Object.values(SQL)) columns.push((await q(sql)).fields.map((field) => field.name));
    expect(columns).toEqual([
      ["channel", "kind", "due_in_the_pause", "lost_at_most"],
      ["channel", "kind", "failed_before", "claimed_without_a_result"],
      ["approved_toll_free_numbers", "stops_without_a_number"],
      ["studio", "lose_texts", "without_email", "with_a_visit_ahead", "with_a_visit_ahead_without_email"],
    ]);
  }));

  it("count the reminders due in the pause, and as lost only the emails whose whole time falls in it", () => seeded(async (q, seed) => {
    const before = await rows(q, SQL.pause);
    const mail = await seed.client();
    await seed.visit(mail, iso(24 * 60 + 30));
    await seed.visit(mail, iso(2 * 60 + 30));
    await seed.visit(mail, iso(2 * 60 + 35), { reminder_2h_sent_at: iso(-60) });
    await seed.visit(mail, iso(2 * 60 + 30), { status: "cancelled" });
    await seed.visit(await seed.client({ email: null }), iso(2 * 60 + 40));
    await seed.visit(await seed.client({ email: null, sms_consent_at: iso(-9999) }), iso(24 * 60));
    const after = await rows(q, SQL.pause);
    expect(added(byKind(before, "due_in_the_pause"), byKind(after, "due_in_the_pause"))).toEqual({ "email 24h": 1, "email 2h": 1, "text 24h": 1 });
    expect(added(byKind(before, "lost_at_most"), byKind(after, "lost_at_most"))).toEqual({ "email 2h": 1 });
  }));

  it("count a failed or unfinished reminder only while its visit is still ahead", () => seeded(async (q, seed) => {
    const before = await rows(q, SQL.failed);
    const client = await seed.client();
    const ahead = (hours: number) => new Date(Date.now() + 5 * 86_400_000 + hours * 3_600_000).toISOString();
    await seed.visit(client, ahead(0), { reminder_24h_send_attempts: 1 });
    await seed.visit(client, ahead(1), { sms_reminder_2h_claimed_at: new Date().toISOString() });
    await seed.visit(client, ahead(2), { reminder_24h_send_attempts: 1, reminder_24h_sent_at: new Date().toISOString() });
    await seed.visit(client, new Date(Date.now() - 86_400_000).toISOString(), { reminder_24h_send_attempts: 1 });
    const after = await rows(q, SQL.failed);
    expect(added(byKind(before, "failed_before"), byKind(after, "failed_before"))).toEqual({ "email 24h": 1 });
    expect(added(byKind(before, "claimed_without_a_result"), byKind(after, "claimed_without_a_result"))).toEqual({ "text 2h": 1 });
  }));

  it("count what stops 0458: an approved toll-free number, and a STOP that names no number", () => seeded(async (q, seed) => {
    const [before] = await rows(q, SQL.stop0458);
    const number = async (phone: string, status: string) => {
      const hex = randomUUID().replaceAll("-", "");
      const studio = randomUUID();
      const sender = (await q(`insert into public.studio_sms_senders (studio_id, provider, status, country, claimed_phone_number, phone_number, phone_number_sid, messaging_service_sid,
        provisioning_claim_key, provisioning_claim_at, provisioning_claim_by_practitioner_id, provisioning_lease_generation, provisioned_at, last_test_ok_at)
        values ($1,'twilio','active','CA',$2,$2,$3,$4,$5,now(),$6,1,now(),now()) returning id`, [studio, phone, `PN${hex}`, `MG${hex}`, `hone-sms-${hex}`, seed.practitionerId])).rows[0]!.id;
      await q(`insert into public.studio_sms_sender_registrations (studio_id, sender_id, phone_number, kind, status) values ($1,$2,$3,'toll_free_verification',$4)`, [studio, sender, phone, status]);
    };
    await number("+18335550171", "approved");
    await number("+18335550172", "pending");
    await seed.client({ sms_opted_out_at: iso(0), sms_opt_out_source: "twilio_stop" });
    await seed.client({ sms_opted_out_at: iso(0), sms_opt_out_source: "practitioner" });
    const [after] = await rows(q, SQL.stop0458);
    expect(Number(after!.approved_toll_free_numbers) - Number(before!.approved_toll_free_numbers)).toBe(1);
    expect(Number(after!.stops_without_a_number) - Number(before!.stops_without_a_number)).toBe(1);
  }));

  it("count each studio's clients who go back to email, and who of them has none", () => seeded(async (q, seed) => {
    const total = (list: Row[], column: string) => list.reduce((sum, row) => sum + Number(row[column]), 0);
    const before = await rows(q, SQL.clients);
    const agreed = { sms_consent_at: iso(-9999) };
    await seed.visit(await seed.client(agreed), new Date(Date.now() + 86_400_000).toISOString());
    await seed.client({ ...agreed, email: null });
    await seed.client({ ...agreed, sms_opted_out_at: iso(0) });
    await seed.client();
    const after = await rows(q, SQL.clients);
    expect(after).toHaveLength(before.length + 1);
    const columns = ["lose_texts", "without_email", "with_a_visit_ahead", "with_a_visit_ahead_without_email"];
    expect(columns.map((column) => total(after, column) - total(before, column))).toEqual([2, 1, 1, 0]);
  }));
});
