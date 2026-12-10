import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { adminQuery, asRole, asUser, closePool, resolveLocalDbUrl, seedStudio, type SeededStudio } from "./helpers/harness";
import { E2E_SUPABASE_URL, E2E_SERVICE_ROLE_KEY } from "@/e2e/helpers/local-env";
import { generateAppointmentToken, hashAppointmentToken } from "@/lib/booking/appointment-token";
import type { EmailSendResult } from "@/lib/email/send-appointment";

// 0452 (HON-223) rebooking reminders on a real database. Every send goes to the fake email provider.

if (typeof (globalThis as { WebSocket?: unknown }).WebSocket === "undefined") {
  (globalThis as { WebSocket?: unknown }).WebSocket = class WebSocketStub {};
}

const TZ = "America/Denver";
const DAY = 86_400_000;
const savedEnv = {
  url: process.env.NEXT_PUBLIC_SUPABASE_URL,
  key: process.env.SUPABASE_SERVICE_ROLE_KEY,
  secret: process.env.APPOINTMENT_SIGNING_SECRET,
};

type Run = typeof import("@/lib/rebooking/reminder-run");
let run: Run;
let admin: SupabaseClient;
let fakeSend: (p: { from: string; to: string; subject: string; html: string; text: string }) => Promise<{ data: unknown; error: unknown }>;
const studios: string[] = [];

type Sent = { to: string; subject: string; html: string; text: string };

function sender(sent: Sent[]) {
  return async (input: Sent & { studioIdentity: unknown }): Promise<EmailSendResult> => {
    sent.push({ to: input.to, subject: input.subject, html: input.html, text: input.text });
    const r = await fakeSend({ from: "x <hello@hone.care>", to: input.to, subject: input.subject, html: input.html, text: input.text });
    return r.error ? { ok: false, error: "provider_rejected", retryable: false } : { ok: true };
  };
}

async function studio(label: string, opts: { on?: boolean; weeks?: number } = {}): Promise<SeededStudio & { slug: string }> {
  const s = await seedStudio(`hon223-${label}`);
  const slug = `hon223-${label}-${s.studioId.slice(0, 8)}`;
  await adminQuery(
    `update public.studios set slug = $2, timezone = $3, send_rebooking_reminders = $4, rebooking_reminder_weeks = $5 where id = $1`,
    [s.studioId, slug, TZ, opts.on ?? true, opts.weeks ?? 8],
  );
  await adminQuery(`update public.clients set email = $2 where id = $1`, [s.clientId, `success+hon223-${s.clientId.slice(0, 8)}@harness.local`]);
  studios.push(s.studioId);
  return { ...s, slug };
}

async function client(studioId: string, email: string | null = null): Promise<string> {
  const id = randomUUID();
  await adminQuery(`insert into public.clients (id, studio_id, name, email) values ($1, $2, $3, $4)`, [
    id, studioId, `Client ${id.slice(0, 6)}`, email ?? `success+hon223-${id.slice(0, 8)}@harness.local`,
  ]);
  return id;
}

async function appt(studioId: string, clientId: string, startsAt: Date, status: string, extra: { practitionerId?: string; notes?: string } = {}): Promise<string> {
  const id = randomUUID();
  const end = new Date(startsAt.getTime() + 60 * 60_000);
  await adminQuery(
    `insert into public.appointments
       (id, studio_id, client_id, practitioner_id, starts_at, ends_at, duration_minutes, buffer_minutes_snapshot, blocked_ends_at, status, notes, cancellation_token_hash)
     values ($1, $2, $3, $4, $5, $6, 60, 0, $6, $7, $8, $9)`,
    [id, studioId, clientId, extra.practitionerId ?? null, startsAt.toISOString(), end.toISOString(), status, extra.notes ?? null, hashAppointmentToken(generateAppointmentToken())],
  );
  return id;
}

async function due(appointmentId: string, nowIso: string): Promise<boolean> {
  const r = await adminQuery(`select public.rebooking_reminder_is_due($1, $2::timestamptz) as d`, [appointmentId, nowIso]);
  return r.rows[0].d as boolean;
}

async function listed(studioId: string): Promise<string[]> {
  const r = await adminQuery(`select appointment_id from public.list_due_rebooking_reminders($1, 200)`, [studioId]);
  return r.rows.map((x) => x.appointment_id as string);
}

const dueNow = () => new Date(Date.now() - (8 * 7 + 2) * DAY);

beforeAll(async () => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = E2E_SUPABASE_URL;
  process.env.SUPABASE_SERVICE_ROLE_KEY = E2E_SERVICE_ROLE_KEY;
  process.env.APPOINTMENT_SIGNING_SECRET = "hon223-db-test-secret-".padEnd(48, "x");
  run = await import("@/lib/rebooking/reminder-run");
  admin = (await import("@/lib/supabase/admin-server")).createAdminClient();
  const fake = await import("@/lib/email/e2e-fake-resend");
  const t = fake.createFakeResendTransport() as unknown as { emails: { send: typeof fakeSend } };
  fakeSend = (p) => t.emails.send(p);
});

afterAll(async () => {
  if (studios.length) await adminQuery(`update public.studios set send_rebooking_reminders = false where id = any($1::uuid[])`, [studios]);
  process.env.NEXT_PUBLIC_SUPABASE_URL = savedEnv.url;
  process.env.SUPABASE_SERVICE_ROLE_KEY = savedEnv.key;
  process.env.APPOINTMENT_SIGNING_SECRET = savedEnv.secret;
  await closePool();
});

describe("0452 eligibility (rebooking_reminder_is_due)", () => {
  it("is due from the studio-local date exactly `weeks` after the visit, not the UTC date", async () => {
    const s = await studio("tz");
    // 23:30 on Oct 15 in Denver is already Oct 16 in UTC.
    const a = await appt(s.studioId, s.clientId, new Date("2026-10-16T05:30:00Z"), "completed");
    // Dec 10 local starts at 07:00Z. Under UTC dates the visit is Oct 16 and due Dec 11, so neither probe would be due.
    expect(await due(a, "2026-12-10T06:59:00Z")).toBe(false);
    expect(await due(a, "2026-12-10T07:01:00Z")).toBe(true);
  });

  it("stops being due 30 days after the due date, so a first enable does not email long-lapsed clients", async () => {
    const s = await studio("window");
    const a = await appt(s.studioId, s.clientId, new Date("2026-06-15T18:00:00Z"), "completed");
    // Due date Aug 10 (local). Last day inside the window: Sep 9.
    expect(await due(a, "2026-09-09T18:00:00Z")).toBe(true);
    expect(await due(a, "2026-09-10T18:00:00Z")).toBe(false);
  });

  it("a future confirmed appointment ends the gap; a cancelled one does not", async () => {
    const s = await studio("future");
    const a = await appt(s.studioId, s.clientId, dueNow(), "completed");
    expect(await due(a, new Date().toISOString())).toBe(true);
    await appt(s.studioId, s.clientId, new Date(Date.now() + 7 * DAY), "cancelled");
    expect(await due(a, new Date().toISOString())).toBe(true);
    await appt(s.studioId, s.clientId, new Date(Date.now() + 8 * DAY), "confirmed");
    expect(await due(a, new Date().toISOString())).toBe(false);
  });

  it("only the client's last completed visit is a gap", async () => {
    const s = await studio("latest");
    const older = await appt(s.studioId, s.clientId, new Date(Date.now() - 70 * DAY), "completed");
    const newer = await appt(s.studioId, s.clientId, dueNow(), "completed");
    expect(await due(older, new Date().toISOString())).toBe(false);
    expect(await due(newer, new Date().toISOString())).toBe(true);
  });

  it("is never due for an opted-out, archived or email-less client, or a client who never completed a visit", async () => {
    const s = await studio("excluded");
    const optedOut = await client(s.studioId);
    const archived = await client(s.studioId);
    const noEmail = await client(s.studioId, null);
    await adminQuery(`update public.clients set email = null where id = $1`, [noEmail]);
    const never = await client(s.studioId);
    const base = dueNow().getTime();
    const ids = {
      optedOut: await appt(s.studioId, optedOut, new Date(base), "completed"),
      archived: await appt(s.studioId, archived, new Date(base - 2 * 3_600_000), "completed"),
      noEmail: await appt(s.studioId, noEmail, new Date(base - 4 * 3_600_000), "completed"),
      never: await appt(s.studioId, never, new Date(base - 6 * 3_600_000), "no_show"),
    };
    await adminQuery(`update public.clients set archived_at = now() where id = $1`, [archived]);
    const r = await adminQuery(`select public.record_client_optional_email_opt_out($1, $2) as ok`, [s.studioId, optedOut]);
    expect(r.rows[0].ok).toBe(true);
    for (const [k, id] of Object.entries(ids)) expect(await due(id, new Date().toISOString()), k).toBe(false);
    expect(await listed(s.studioId)).toEqual([]);
  });

  it("with the setting off, nothing is due, listed or claimable", async () => {
    const s = await studio("off", { on: false });
    const a = await appt(s.studioId, s.clientId, dueNow(), "completed");
    expect(await due(a, new Date().toISOString())).toBe(false);
    expect(await listed(s.studioId)).toEqual([]);
    const c = await adminQuery(`select public.claim_email_send($1, 'rebooking_reminder') as won`, [a]);
    expect(c.rows[0].won).toBe(false);
  });
});

describe("0452 sending through the claim pair", () => {
  it("a studio with the setting off gets zero sends from a run", async () => {
    const s = await studio("run-off", { on: false });
    await appt(s.studioId, s.clientId, dueNow(), "completed");
    const sent: Sent[] = [];
    await run.runRebookingReminders({ admin, send: sender(sent), appOrigin: () => "https://app.hon223.test" });
    expect(sent.filter((m) => m.text.includes(s.slug))).toEqual([]);
  });

  it("two concurrent runs send exactly one email per gap, and a later run sends none", async () => {
    const s = await studio("concurrent");
    const a = await appt(s.studioId, s.clientId, dueNow(), "completed");
    const sent: Sent[] = [];
    const deps = { admin, send: sender(sent), appOrigin: () => "https://app.hon223.test" };
    await Promise.all([run.runRebookingReminders(deps), run.runRebookingReminders(deps)]);
    expect(sent.filter((m) => m.text.includes(`/book/${s.slug}`))).toHaveLength(1);
    const row = await adminQuery(
      `select rebooking_reminder_sent_at is not null as sent, rebooking_reminder_send_attempts as n, rebooking_reminder_claimed_at as c from public.appointments where id = $1`,
      [a],
    );
    expect(row.rows[0]).toEqual({ sent: true, n: 1, c: null });
    await run.runRebookingReminders(deps);
    expect(sent.filter((m) => m.text.includes(`/book/${s.slug}`))).toHaveLength(1);
    expect(await listed(s.studioId)).toEqual([]);
  });

  it("two claims racing on separate connections: exactly one wins", async () => {
    const s = await studio("race");
    const a = await appt(s.studioId, s.clientId, dueNow(), "completed");
    const conns = [new Client({ connectionString: resolveLocalDbUrl() }), new Client({ connectionString: resolveLocalDbUrl() })];
    await Promise.all(conns.map((c) => c.connect()));
    try {
      const results = await Promise.all(
        conns.map((c) => c.query(`select public.claim_email_send($1, 'rebooking_reminder') as won`, [a]).then((r) => r.rows[0].won as boolean)),
      );
      expect(results.filter(Boolean)).toHaveLength(1);
    } finally {
      await Promise.all(conns.map((c) => c.end()));
    }
  });

  it("a new completed visit opens a new gap with its own once", async () => {
    const s = await studio("regap");
    const first = await appt(s.studioId, s.clientId, new Date(Date.now() - 200 * DAY), "completed");
    await adminQuery(`update public.appointments set rebooking_reminder_sent_at = now() - interval '140 days' where id = $1`, [first]);
    const second = await appt(s.studioId, s.clientId, dueNow(), "completed");
    expect(await listed(s.studioId)).toEqual([second]);
  });

  it("the email carries the studio name and booking link and no treatment details", async () => {
    const s = await studio("content");
    const practitionerName = "Quillon Sentinel";
    await adminQuery(`update public.practitioners set display_name = $2 where id = $1`, [s.practitionerId, practitionerName]);
    await appt(s.studioId, s.clientId, dueNow(), "completed", { practitionerId: s.practitionerId, notes: "Thermolysis upper lip 25 min HON223MARK" });
    const sent: Sent[] = [];
    await run.runRebookingReminders({ admin, send: sender(sent), appOrigin: () => "https://app.hon223.test" });
    const mine = sent.filter((m) => m.text.includes(`/book/${s.slug}`));
    expect(mine).toHaveLength(1);
    const m = mine[0];
    expect(m.subject).toBe(`Time to book your next visit at Harness hon223-content`);
    expect(m.text).toContain(`https://app.hon223.test/book/${s.slug}\n`);
    for (const body of [m.subject, m.html, m.text]) {
      expect(body).not.toContain("HON223MARK");
      expect(body).not.toContain("Thermolysis");
      expect(body).not.toContain(practitionerName);
    }
  });
});

describe("0452 isolation and authority", () => {
  it("lists only the named studio, and an opt-out names its own studio's client only", async () => {
    const a = await studio("iso-a");
    const b = await studio("iso-b");
    const aAppt = await appt(a.studioId, a.clientId, dueNow(), "completed");
    const bAppt = await appt(b.studioId, b.clientId, dueNow(), "completed");
    expect(await listed(a.studioId)).toEqual([aAppt]);
    expect(await listed(b.studioId)).toEqual([bAppt]);
    const cross = await adminQuery(`select public.record_client_optional_email_opt_out($1, $2) as ok`, [a.studioId, b.clientId]);
    expect(cross.rows[0].ok).toBe(false);
    const r = await adminQuery(`select optional_email_opted_out_at from public.clients where id = $1`, [b.clientId]);
    expect(r.rows[0].optional_email_opted_out_at).toBeNull();
  });

  it("an owner cannot switch the reminders on or off; the operator (service role) can", async () => {
    const s = await studio("guard", { on: false });
    const weeks = await asUser(s.userId, (q) =>
      q(`update public.studios set rebooking_reminder_weeks = 6 where id = $1 returning rebooking_reminder_weeks`, [s.studioId]),
    );
    expect(weeks.rows).toEqual([{ rebooking_reminder_weeks: 6 }]);
    await expect(
      asUser(s.userId, (q) => q(`update public.studios set send_rebooking_reminders = true where id = $1`, [s.studioId])),
    ).rejects.toMatchObject({ code: "42501" });
    const r = await asRole("service_role", (q) =>
      q(`update public.studios set send_rebooking_reminders = true where id = $1 returning send_rebooking_reminders`, [s.studioId]),
    );
    expect(r.rows[0].send_rebooking_reminders).toBe(true);
  });

  it("an owner session cannot clear or move a client's opt-out; the service-role command still records it", async () => {
    const s = await studio("optout-guard");
    const r = await asRole("service_role", (q) => q(`select public.record_client_optional_email_opt_out($1, $2) as ok`, [s.studioId, s.clientId]));
    expect(r.rows[0].ok).toBe(true);
    await adminQuery(`select public.record_client_optional_email_opt_out($1, $2)`, [s.studioId, s.clientId]);
    const before = (await adminQuery(`select optional_email_opted_out_at as t from public.clients where id = $1`, [s.clientId])).rows[0].t as Date;
    expect(before).not.toBeNull();
    await expect(
      asUser(s.userId, (q) => q(`update public.clients set optional_email_opted_out_at = null where id = $1`, [s.clientId])),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      asUser(s.userId, (q) => q(`update public.clients set optional_email_opted_out_at = now() + interval '1 day' where id = $1`, [s.clientId])),
    ).rejects.toMatchObject({ code: "23514" });
    const again = await adminQuery(`select public.record_client_optional_email_opt_out($1, $2) as ok`, [s.studioId, s.clientId]);
    expect(again.rows[0].ok).toBe(true);
    const after = (await adminQuery(`select optional_email_opted_out_at as t from public.clients where id = $1`, [s.clientId])).rows[0].t as Date;
    expect(after.toISOString()).toBe(before.toISOString());
  });

  it("an owner session recording an opt-out gets the database clock, not a chosen time", async () => {
    const s = await studio("optout-member");
    await asUser(s.userId, (q) => q(`update public.clients set optional_email_opted_out_at = '2001-01-01T00:00:00Z' where id = $1`, [s.clientId]));
    const t = (await adminQuery(`select optional_email_opted_out_at as t from public.clients where id = $1`, [s.clientId])).rows[0].t as Date;
    expect(t.getUTCFullYear()).toBeGreaterThan(2001);
  });

  it("an owner session cannot reset or rewind the sent marker, so a reminded gap stays closed", async () => {
    const s = await studio("sent-guard");
    const a = await appt(s.studioId, s.clientId, dueNow(), "completed");
    const won = await adminQuery(`select public.claim_email_send($1, 'rebooking_reminder') as won`, [a]);
    expect(won.rows[0].won).toBe(true);
    await adminQuery(`select public.record_email_result($1, 'rebooking_reminder', true)`, [a]);
    for (const sql of [
      `update public.appointments set rebooking_reminder_sent_at = null where id = $1`,
      `update public.appointments set rebooking_reminder_sent_at = rebooking_reminder_sent_at - interval '1 year' where id = $1`,
      `update public.appointments set rebooking_reminder_send_attempts = 0, rebooking_reminder_claimed_at = null where id = $1`,
    ]) {
      await expect(asUser(s.userId, (q) => q(sql, [a])), sql).rejects.toMatchObject({ code: "42501" });
    }
    const row = await adminQuery(`select rebooking_reminder_sent_at is not null as sent from public.appointments where id = $1`, [a]);
    expect(row.rows[0].sent).toBe(true);
    expect(await listed(s.studioId)).toEqual([]);
  });

  it("the claim-column guard holds on its own, even if a later grant and policy let browser sessions update appointments", async () => {
    const s = await studio("sent-guard-grant");
    const a = await appt(s.studioId, s.clientId, dueNow(), "completed");
    await adminQuery(`update public.appointments set rebooking_reminder_sent_at = now() where id = $1`, [a]);
    const c = new Client({ connectionString: resolveLocalDbUrl() });
    await c.connect();
    try {
      await c.query("begin");
      await c.query("grant update (rebooking_reminder_sent_at) on public.appointments to authenticated");
      await c.query("create policy hon223_tmp_member_update on public.appointments for update to authenticated using (true) with check (true)");
      await c.query("set local role authenticated");
      await c.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: s.userId, role: "authenticated" })]);
      await expect(c.query(`update public.appointments set rebooking_reminder_sent_at = null where id = $1 returning id`, [a])).rejects.toMatchObject({ code: "42501" });
    } finally {
      await c.query("rollback").catch(() => undefined);
      await c.end();
    }
    const priv = await adminQuery(
      `select has_column_privilege('authenticated', 'public.appointments', 'rebooking_reminder_sent_at', 'UPDATE') as p,
              (select count(*)::int from pg_policy where polname = 'hon223_tmp_member_update') as tmp`,
    );
    expect(priv.rows[0]).toEqual({ p: false, tmp: 0 });
  });

  it("no browser role can call the new commands", async () => {
    const id = randomUUID();
    const calls = [
      [`select public.list_due_rebooking_reminders($1, 10)`, [id]],
      [`select public.rebooking_reminder_is_due($1, now())`, [id]],
      [`select public.record_client_optional_email_opt_out($1, $1)`, [id]],
      [`select public.claim_email_send($1, 'rebooking_reminder')`, [id]],
    ] as const;
    for (const role of ["anon", "authenticated"] as const) {
      for (const [sql, params] of calls) {
        await expect(asRole(role, (q) => q(sql, [...params])), `${role}: ${sql}`).rejects.toMatchObject({ code: "42501" });
      }
    }
    for (const [sql, params] of calls) await asRole("service_role", (q) => q(sql, [...params]));
  });
});
