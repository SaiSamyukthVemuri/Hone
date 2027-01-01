import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { Client } from "pg";
import { createHash, randomUUID } from "node:crypto";
import { adminQuery, adminTx, asRole, asUser, closePool, resolveLocalDbUrl } from "./helpers/harness";
import { dropSynthStudio, seedStudioWideOpenAllWeek, seedSynthStudioB, type SynthStudio } from "./helpers/synth-fleet";

let B: SynthStudio;
let svc15: string;
let svc30: string;
const P = (i: number) => B.practitioners[i].practitionerId;
const owner = () => B.practitioners.find((p) => p.role === "owner")!;
const staff = () => B.practitioners.find((p) => p.role === "practitioner")!;
const T = (hhmm: string) => `2031-09-15T${hhmm}:00.000Z`;
const md5 = (s: string | null) => createHash("md5").update(s ?? "", "utf8").digest("hex");
const hash64 = () => (randomUUID() + randomUUID()).replace(/-/g, "");

async function addService(name: string, minutes: number, staffBooking?: "enabled" | "archived") {
  const r = await adminQuery(
    `insert into public.services (id, studio_id, name, default_duration_minutes, price_cents, active${staffBooking ? ", staff_booking" : ""})
     values ($1,$2,$3,$4,5000,${staffBooking ? "false,$5" : "true"}) returning id`,
    [randomUUID(), B.studioId, name, minutes, ...(staffBooking ? [staffBooking] : [])],
  );
  const id = r.rows[0].id as string;
  for (const p of B.practitioners) {
    await adminQuery(
      `insert into public.service_practitioners (studio_id, service_id, practitioner_id)
       select $1,$2,$3 where not exists (select 1 from public.service_practitioners where service_id=$2 and practitioner_id=$3)`,
      [B.studioId, id, p.practitionerId],
    );
  }
  return id;
}

beforeEach(async () => {
  B = await seedSynthStudioB();
  await adminQuery(
    `update public.studios set practitioner_capacity_enabled = true,
       practitioner_capacity_booking_enabled = true, timezone = 'UTC', buffer_minutes = 0 where id = $1`,
    [B.studioId],
  );
  await seedStudioWideOpenAllWeek(B.studioId);
  svc15 = await addService("Electrolysis 15", 15);
  svc30 = await addService("Electrolysis 30", 30);
});
afterEach(async () => {
  if (B) await dropSynthStudio(B);
});
afterAll(async () => {
  await closePool();
});

type Seeded = { id: string; s: string; e: string; svc: string; pr: string; notes: string | null };
async function seedAppt(practitionerId: string, start: string, durMin = 15, serviceId = svc15, notes: string | null = "Bring water"): Promise<Seeded> {
  const end = new Date(new Date(start).getTime() + durMin * 60_000).toISOString();
  const r = await adminQuery(
    `insert into public.appointments
       (id, studio_id, practitioner_id, client_id, service_id, starts_at, ends_at, duration_minutes, status, notes, cancellation_token_hash)
     values (gen_random_uuid(),$1,$2,$3,$4,$5::timestamptz,$6::timestamptz,$7,'confirmed',$8,$9)
     returning id, starts_at::text s, ends_at::text e`,
    [B.studioId, practitionerId, B.clientId, serviceId, start, end, durMin, notes, hash64()],
  );
  return { id: r.rows[0].id, s: r.rows[0].s, e: r.rows[0].e, svc: serviceId, pr: practitionerId, notes };
}

type Next = { start?: string; service?: string; duration?: number; practitioner?: string | null; setNotes?: boolean; notes?: string | null; override?: boolean };
function args(a: Seeded, actor: string, n: Next) {
  return [
    a.id, B.studioId, actor, a.s, a.e, a.svc, a.pr, md5(a.notes),
    n.start ?? a.s, n.service ?? a.svc, n.duration ?? null, n.practitioner ?? null,
    n.setNotes ?? false, n.notes ?? null, n.override ?? false,
  ];
}
const SQL = `select * from public.edit_appointment($1,$2,$3,$4::timestamptz,$5::timestamptz,$6,$7,$8,$9::timestamptz,$10,$11,$12,$13,$14,$15)`;
const MOVE = `select * from public.move_or_reassign_appointment($1,$2,$3,null,$4::timestamptz,$5::timestamptz,$6::timestamptz,false)`;
const moveArgs = (a: Seeded, start: string) => [a.id, B.studioId, owner().practitionerId, a.s, a.e, start];
type Out = { ok: true; row: Record<string, unknown> } | { ok: false; code: string | undefined };
const edit = (a: Seeded, actor: string, n: Next): Promise<Out> =>
  adminQuery(SQL, args(a, actor, n))
    .then((r) => ({ ok: true as const, row: r.rows[0] as Record<string, unknown> }))
    .catch((e) => ({ ok: false as const, code: (e as { code?: string }).code }));
const row = (id: string) =>
  adminQuery(
    `select starts_at::text s, ends_at::text e, duration_minutes d, service_id, practitioner_id, notes, sync_version, status
       from public.appointments where id=$1`,
    [id],
  ).then((r) => r.rows[0]);
const reminders = (id: string) =>
  adminQuery(
    `select jsonb_object_agg(k, v) r from public.appointments a, jsonb_each(to_jsonb(a)) e(k, v) where a.id = $1 and k like '%reminder%'`,
    [id],
  ).then((r) => r.rows[0].r as Record<string, unknown>);
const audits = (id: string) =>
  adminQuery(`select action, actor_type, actor_practitioner_id, details from public.appointment_audit where appointment_id=$1 and action='edited'`, [id]).then((r) => r.rows);

describe("0745 edit_appointment", () => {
  it("turns a 15-minute visit into a 30-minute one in place: same start, new end, one audit row with before and after", async () => {
    const a = await seedAppt(P(1), T("13:00"));
    const r = await edit(a, owner().practitionerId, { service: svc30, duration: 30 });
    expect(r).toMatchObject({ ok: true, row: { result: "edited", appointment_id: a.id } });
    if (r.ok) expect(r.row.changed).toEqual(["duration", "service"]);
    const after = await row(a.id);
    expect(after.s).toContain("13:00:00");
    expect(after.e).toContain("13:30:00");
    expect(after.d).toBe(30);
    expect(after.service_id).toBe(svc30);
    const log = await audits(a.id);
    expect(log).toHaveLength(1);
    expect(log[0].actor_type).toBe("practitioner");
    expect(log[0].actor_practitioner_id).toBe(owner().practitionerId);
    expect(log[0].details).toMatchObject({
      previous_duration_minutes: 15,
      new_duration_minutes: 30,
      previous_service_id: svc15,
      new_service_id: svc30,
      previous_notes_length: 11,
      new_notes_length: 11,
    });
    expect(JSON.stringify(log[0].details)).not.toContain("Bring water");
  });

  it("a service change at the same time bumps sync_version", async () => {
    const a = await seedAppt(P(1), T("13:00"));
    const before = await row(a.id);
    await edit(a, owner().practitionerId, { service: svc30, duration: 15 });
    const mid = await row(a.id);
    expect(Number(mid.sync_version)).toBe(Number(before.sync_version) + 1);
  });

  it("a start change leaves the reminder record exactly as a move leaves it", async () => {
    const sent = (id: string) =>
      adminQuery(`update public.appointments set reminder_24h_sent_at = '2031-09-14T13:00:00Z', sms_reminder_24h_sent_at = '2031-09-14T13:00:00Z' where id = $1`, [id]);
    const a = await seedAppt(P(1), T("13:00"));
    const b = await seedAppt(P(1), T("16:00"));
    await sent(a.id);
    await sent(b.id);
    const before = await reminders(a.id);
    expect(before.reminder_24h_sent_at).not.toBeNull();
    expect(await edit(a, owner().practitionerId, { start: T("15:00") })).toMatchObject({ ok: true, row: { result: "edited" } });
    const moved = await adminQuery(MOVE, moveArgs(b, T("18:00")));
    expect(moved.rows[0].result).toBe("moved");
    expect(await reminders(a.id)).toEqual(before);
    expect(await reminders(b.id)).toEqual(before);
  });

  it("accepts a staff-only service once the services table has that setting, and no other inactive service", async () => {
    const a = await seedAppt(P(1), T("13:00"));
    await adminQuery(`update public.services set active = false where id = $1`, [svc30]);
    expect(await edit(a, owner().practitionerId, { service: svc30, duration: 30 })).toMatchObject({ ok: true, row: { result: "invalid_service" } });
    const has = await adminQuery(`select 1 from information_schema.columns where table_schema='public' and table_name='services' and column_name='staff_booking'`);
    if (has.rows.length === 0) return;
    const staffOnly = await addService("Staff only 30", 30, "enabled");
    expect(await edit(a, owner().practitionerId, { service: staffOnly, duration: 30 })).toMatchObject({ ok: true, row: { result: "edited" } });
    const archived = await addService("Staff only, archived", 30, "archived");
    expect(await edit({ ...a, e: T("13:30"), svc: staffOnly }, owner().practitionerId, { service: archived })).toMatchObject({ ok: true, row: { result: "invalid_service" } });
  });

  it("refuses a stale edit: changed start, service, practitioner or notes since the form opened", async () => {
    const a = await seedAppt(P(1), T("13:00"));
    for (const stale of [
      { ...a, s: T("12:00") },
      { ...a, svc: svc30 },
      { ...a, pr: P(2) },
      { ...a, notes: "Something else" },
    ]) {
      expect(await edit(stale, owner().practitionerId, { duration: 30, service: svc30 })).toMatchObject({
        ok: true,
        row: { result: "stale_appointment" },
      });
    }
    expect((await row(a.id)).d).toBe(15);
    expect(await audits(a.id)).toHaveLength(0);
  });

  it("two staff saving at once: the second waits for the row lock, then sees stale and writes nothing", async () => {
    const a = await seedAppt(P(1), T("13:00"));
    const c1 = new Client({ connectionString: resolveLocalDbUrl() });
    const c2 = new Client({ connectionString: resolveLocalDbUrl() });
    await c1.connect();
    await c2.connect();
    try {
      await c1.query("begin");
      const first = await c1.query(SQL, args(a, owner().practitionerId, { service: svc30, duration: 30 }));
      expect(first.rows[0].result).toBe("edited");
      const second = c2.query(SQL, args(a, owner().practitionerId, { notes: "Second writer", setNotes: true }));
      await new Promise((r) => setTimeout(r, 300));
      await c1.query("commit");
      const res = await second;
      expect(res.rows[0].result).toBe("stale_appointment");
    } finally {
      await c1.end();
      await c2.end();
    }
    const after = await row(a.id);
    expect(after.d).toBe(30);
    expect(after.notes).toBe("Bring water");
    expect(await audits(a.id)).toHaveLength(1);
  });

  it("an extension into the next appointment is refused by the overlap guard and moves nobody", async () => {
    const a = await seedAppt(P(1), T("13:00"));
    const next = await seedAppt(P(1), T("13:15"));
    const r = await edit(a, owner().practitionerId, { service: svc30, duration: 30 });
    expect(r.ok ? r.row.result : r.code).toMatch(/^(23P01|HB001|buffer_conflict)$/);
    expect((await row(a.id)).d).toBe(15);
    expect((await row(next.id)).s).toContain("13:15:00");
  });

  it("protects charted visits from a service or length change but still allows a time change", async () => {
    const a = await seedAppt(P(1), T("13:00"));
    await adminQuery(
      `insert into public.sessions (id, studio_id, client_id, practitioner_id, modality, appointment_id)
       values (gen_random_uuid(), $1, $2, $3, 'electrolysis', $4)`,
      [B.studioId, B.clientId, P(1), a.id],
    );
    expect(await edit(a, owner().practitionerId, { service: svc30, duration: 30 })).toMatchObject({
      ok: true,
      row: { result: "protected_linked_session" },
    });
    expect(await edit(a, owner().practitionerId, { start: T("14:00") })).toMatchObject({ ok: true, row: { result: "edited" } });
  });

  // Constraint: these rows need a finished visit in real use; replica mode skips that trigger, the checks still apply.
  const plant = (sql: string, params: unknown[]) => adminTx(async (q) => {
    await q("set local session_replication_role = replica");
    return (await q(sql, params)).rows;
  });
  const attempt = (a: Seeded, reason: string, status: string, sessionId: string | null = null, stripeStatus: string | null = null) => plant(
    `insert into public.payment_charge_attempts (studio_id, client_id, appointment_id, session_id, charge_reason, status, amount_cents, created_by_practitioner_id, stripe_payment_intent_id, stripe_charge_id, charged_at, stripe_status)
     values ($1,$2,$3,$4,$5,$6,2500,$7, case when $6 = 'succeeded' then 'pi_' || $8 end, case when $6 = 'succeeded' then 'ch_' || $8 end, case when $6 = 'succeeded' then now() end, $9)`,
    [B.studioId, B.clientId, sessionId ? null : a.id, sessionId, reason, status, owner().practitionerId, hash64(), stripeStatus],
  );
  const refusesShape = async (a: Seeded, result: string) => {
    expect(await edit(a, owner().practitionerId, { service: svc30, duration: 30 })).toMatchObject({ ok: true, row: { result } });
    expect(await edit(a, owner().practitionerId, { duration: 30 })).toMatchObject({ ok: true, row: { result } });
    expect(await row(a.id)).toMatchObject({ d: 15, service_id: svc15 });
  };

  it.each(["late_cancellation_fee", "no_show_fee"])("protects a visit with a %s, and frees it once that attempt is cancelled or failed with nothing open at Stripe", async (reason) => {
    for (const [i, status] of ["ready", "pending_stripe", "succeeded", "failed"].entries()) {
      const a = await seedAppt(P(1), T(`${10 + i}:00`));
      await attempt(a, reason, status);
      await refusesShape(a, "protected_manual_fee");
      expect(await edit(a, owner().practitionerId, { setNotes: true, notes: "Still editable" })).toMatchObject({ ok: true, row: { result: "edited" } });
    }
    for (const [i, [status, stripeStatus]] of ([["cancelled", null], ["failed", "no_intent_created"]] as const).entries()) {
      const a = await seedAppt(P(1), T(`${15 + i}:00`));
      await attempt(a, reason, status, null, stripeStatus);
      expect(await edit(a, owner().practitionerId, { service: svc30, duration: 30 })).toMatchObject({ ok: true, row: { result: "edited" } });
    }
  });

  it("protects a visit whose card payment hangs off a chart that was removed", async () => {
    const a = await seedAppt(P(1), T("13:00"));
    const [session] = await plant(
      `insert into public.sessions (studio_id, client_id, practitioner_id, modality, appointment_id, deleted_at) values ($1,$2,$3,'electrolysis',$4, now()) returning id`,
      [B.studioId, B.clientId, P(1), a.id],
    );
    expect((await adminQuery(`select public.appointment_has_blocking_dependents($1,$2) v`, [a.id, B.studioId])).rows[0].v).toBeNull();
    await attempt(a, "session_payment", "succeeded", session.id as string);
    await refusesShape(a, "protected_payment_state");
  });

  it("protects a visit settled as paid or waived, and only that: still owes leaves it open", async () => {
    const settle = (a: Seeded, method: string) => plant(
      `insert into public.appointment_settlements (studio_id, appointment_id, method, amount_cents, recorded_by_practitioner_id) values ($1,$2,$3,5000,$4)`,
      [B.studioId, a.id, method, owner().practitionerId],
    );
    try {
      for (const [i, method] of ["paid_cash", "paid_e_transfer", "paid_other_external", "waived"].entries()) {
        const a = await seedAppt(P(1), T(`${10 + i}:00`));
        await settle(a, method);
        await refusesShape(a, "protected_settled");
      }
      const owes = await seedAppt(P(1), T("15:00"));
      await settle(owes, "still_owes");
      expect(await edit(owes, owner().practitionerId, { service: svc30, duration: 30 })).toMatchObject({ ok: true, row: { result: "edited" } });
    } finally {
      await plant(`delete from public.appointment_settlements where studio_id = $1`, [B.studioId]);
    }
  });

  it("protects completed, cancelled and started appointments", async () => {
    const done = await seedAppt(P(1), T("13:00"));
    await adminQuery(`update public.appointments set status='completed' where id=$1`, [done.id]);
    expect(await edit(done, owner().practitionerId, { duration: 30, service: svc30 })).toMatchObject({
      ok: true,
      row: { result: "appointment_not_editable" },
    });
    const past = await adminQuery(
      `insert into public.appointments (id, studio_id, practitioner_id, client_id, service_id, starts_at, ends_at, duration_minutes, status, cancellation_token_hash)
       values (gen_random_uuid(),$1,$2,$3,$4, now() - interval '1 hour', now() - interval '45 minutes', 15, 'confirmed', $5)
       returning id, starts_at::text s, ends_at::text e`,
      [B.studioId, P(1), B.clientId, svc15, hash64()],
    );
    const p: Seeded = { id: past.rows[0].id, s: past.rows[0].s, e: past.rows[0].e, svc: svc15, pr: P(1), notes: null };
    expect(await edit(p, owner().practitionerId, { setNotes: true, notes: "x" })).toMatchObject({
      ok: true,
      row: { result: "appointment_not_editable" },
    });
  });

  it("checks eligibility: a practitioner not set up for the new service is refused", async () => {
    const a = await seedAppt(P(1), T("13:00"));
    await adminQuery(`delete from public.service_practitioners where service_id=$1 and practitioner_id=$2`, [svc30, P(1)]);
    expect(await edit(a, owner().practitionerId, { service: svc30, duration: 30 })).toMatchObject({
      ok: true,
      row: { result: "not_eligible" },
    });
  });

  it("applies the role rules: a practitioner edits only their own appointment, at the service length, without reassigning", async () => {
    const me = staff().practitionerId;
    const mine = await seedAppt(me, T("13:00"));
    expect(await edit(mine, me, { service: svc30, duration: 30 })).toMatchObject({ ok: true, row: { result: "edited" } });
    const mine2 = await seedAppt(me, T("15:00"));
    expect(await edit(mine2, me, { duration: 45 })).toMatchObject({ ok: true, row: { result: "not_authorized" } });
    expect(await edit(mine2, me, { practitioner: owner().practitionerId })).toMatchObject({ ok: true, row: { result: "not_authorized" } });
    expect(await edit(mine2, me, { start: T("16:00"), override: true })).toMatchObject({ ok: true, row: { result: "not_authorized" } });
    const theirs = await seedAppt(owner().practitionerId, T("17:00"));
    expect(await edit(theirs, me, { setNotes: true, notes: "x" })).toMatchObject({ ok: true, row: { result: "not_authorized" } });
  });

  it("owner duration override must be 15 to 360 minutes in steps of 15", async () => {
    const a = await seedAppt(P(1), T("10:00"));
    expect(await edit(a, owner().practitionerId, { duration: 20 })).toMatchObject({ ok: true, row: { result: "invalid_duration" } });
    expect(await edit(a, owner().practitionerId, { duration: 45 })).toMatchObject({ ok: true, row: { result: "edited" } });
  });

  it("a notes-only edit writes notes, leaves the schedule alone and audits lengths only", async () => {
    const a = await seedAppt(P(1), T("13:00"));
    const before = await row(a.id);
    const r = await edit(a, owner().practitionerId, { setNotes: true, notes: "  New studio note  " });
    expect(r).toMatchObject({ ok: true, row: { result: "edited" } });
    if (r.ok) expect(r.row.changed).toEqual(["notes"]);
    const after = await row(a.id);
    expect(after.notes).toBe("New studio note");
    expect(after.sync_version).toBe(before.sync_version);
    expect(JSON.stringify((await audits(a.id))[0].details)).not.toContain("New studio note");
    const same = { ...a, notes: "New studio note" };
    expect(await edit(same, owner().practitionerId, {})).toMatchObject({ ok: true, row: { result: "no_change" } });
  });

  it("is service_role only: anon and authenticated are denied (42501)", async () => {
    const a = await seedAppt(P(1), T("13:00"));
    const call = (q: (t: string, p?: unknown[]) => Promise<unknown>) => q(SQL, args(a, owner().practitionerId, { duration: 30, service: svc30 }));
    const code = (p: Promise<unknown>) => p.then(() => "ok").catch((e) => (e as { code?: string }).code);
    expect(await code(asRole("anon", call))).toBe("42501");
    expect(await code(asUser(owner().userId, call))).toBe("42501");
  });

  it("the studio notice for service and length changes is off by default", async () => {
    const r = await adminQuery(`select appointment_edit_notice_enabled v from public.studios where id=$1`, [B.studioId]);
    expect(r.rows[0].v).toBe(false);
  });

  it("no signed-in user can change that switch, the studio owner included, and the operator can", async () => {
    const write = (column: string) => asUser(owner().userId, (q) => q(`update public.studios set ${column} where id = $1 returning id`, [B.studioId]))
      .then((r) => r.rows.length, (e) => (e as { code?: string }).code);
    const on = async () => (await adminQuery(`select appointment_edit_notice_enabled v from public.studios where id = $1`, [B.studioId])).rows[0].v;
    expect(await write("buffer_minutes = 5"), "CONTROL: the owner can write this studio").toBe(1);
    expect(await write("appointment_edit_notice_enabled = true")).toBe("42501");
    expect(await write("appointment_edit_notice_enabled = false"), "writing the same value is not a change").toBe(1);
    expect(await on()).toBe(false);
    await adminQuery(`update public.studios set appointment_edit_notice_enabled = true where id = $1`, [B.studioId]);
    expect(await on()).toBe(true);
    expect(await write("appointment_edit_notice_enabled = false")).toBe("42501");
  });
});

describe("0745 edit_appointment against another command on the same visit, two connections", () => {
  type Settled = { result: string } | { code: string };
  const settle = (p: Promise<{ rows: Array<Record<string, unknown>> }>): Promise<Settled> =>
    p.then((r) => ({ result: String(r.rows[0]?.result) })).catch((e) => ({ code: String((e as { code?: string }).code) }));
  const conn = async () => {
    const c = new Client({ connectionString: resolveLocalDbUrl() });
    await c.connect();
    return c;
  };
  async function untilBlocked(pid: number): Promise<boolean> {
    for (let i = 0; i < 100; i += 1) {
      const r = await adminQuery(`select wait_event_type w from pg_stat_activity where pid = $1`, [pid]);
      if (r.rows[0]?.w === "Lock") return true;
      await new Promise((done) => setTimeout(done, 50));
    }
    return false;
  }
  const pidOf = async (c: Client) => (await c.query("select pg_backend_pid() pid")).rows[0].pid as number;
  const CANCEL = `select public.practitioner_cancel_appointment($1, $2, $3, 'test') as result`;
  const cancelArgs = (a: Seeded) => [a.id, B.studioId, owner().practitionerId];

  async function firstHolds(first: (c: Client) => Promise<unknown>, second: (c: Client) => Promise<{ rows: Array<Record<string, unknown>> }>) {
    const c1 = await conn();
    const c2 = await conn();
    try {
      const pid2 = await pidOf(c2);
      await c1.query("begin");
      await first(c1);
      const waiting = settle(second(c2));
      expect(await untilBlocked(pid2), "the second command waits for the first").toBe(true);
      await c1.query("commit");
      return await waiting;
    } finally {
      await c1.end();
      await c2.end();
    }
  }

  it("a move that waits for an edit is refused as stale", async () => {
    const a = await seedAppt(P(1), T("13:00"));
    const late = await firstHolds(
      (c) => c.query(SQL, args(a, owner().practitionerId, { service: svc30, duration: 30 })),
      (c) => c.query(MOVE, moveArgs(a, T("15:00"))),
    );
    expect(late).toEqual({ result: "stale_appointment" });
    expect(await row(a.id)).toMatchObject({ d: 30, service_id: svc30 });
    expect((await row(a.id)).s).toContain("13:00:00");
  });

  it("an edit that waits for a move is refused as stale and writes nothing", async () => {
    const a = await seedAppt(P(1), T("13:00"));
    const late = await firstHolds(
      (c) => c.query(MOVE, moveArgs(a, T("15:00"))),
      (c) => c.query(SQL, args(a, owner().practitionerId, { service: svc30, duration: 30 })),
    );
    expect(late).toEqual({ result: "stale_appointment" });
    expect((await row(a.id)).d).toBe(15);
    expect((await row(a.id)).s).toContain("15:00:00");
    expect(await audits(a.id)).toHaveLength(0);
  });

  it("an edit that waits for a cancel never brings the visit back", async () => {
    const a = await seedAppt(P(1), T("13:00"));
    const late = await firstHolds(
      (c) => c.query(CANCEL, cancelArgs(a)),
      (c) => c.query(SQL, args(a, owner().practitionerId, { service: svc30, duration: 30 })),
    );
    expect(late).toEqual({ result: "appointment_not_editable" });
    expect(await row(a.id)).toMatchObject({ status: "cancelled", d: 15 });
  });

  it("a cancel that waits for an edit cancels the edited visit", async () => {
    const a = await seedAppt(P(1), T("13:00"));
    const late = await firstHolds(
      (c) => c.query(SQL, args(a, owner().practitionerId, { service: svc30, duration: 30 })),
      (c) => c.query(CANCEL, cancelArgs(a)),
    );
    expect("code" in late).toBe(false);
    expect(await row(a.id)).toMatchObject({ status: "cancelled", d: 30, service_id: svc30 });
  });

  it("edit and move released together: exactly one wins, every round", async () => {
    const c1 = await conn();
    const c2 = await conn();
    try {
      for (let i = 0; i < 12; i += 1) {
        const a = await seedAppt(P(1), T(`${String(i + 1).padStart(2, "0")}:00`));
        const both = await Promise.all([
          settle(c1.query(SQL, args(a, owner().practitionerId, { duration: 30, service: svc30 }))),
          settle(c2.query(MOVE, moveArgs(a, T(`${String(i + 1).padStart(2, "0")}:30`)))),
        ]);
        const names = both.map((o) => ("result" in o ? o.result : o.code)).sort();
        expect([["edited", "stale_appointment"], ["moved", "stale_appointment"]], `round ${i}`).toContainEqual(names);
      }
    } finally {
      await c1.end();
      await c2.end();
    }
  });

  // Constraint: until cancel takes the studio lock first (0743), a clash can end in 40P01; the loser must then have written nothing.
  it("edit and cancel released together: the visit ends whole, and a deadlock loser writes nothing", async () => {
    const c1 = await conn();
    const c2 = await conn();
    try {
      for (let i = 0; i < 12; i += 1) {
        const a = await seedAppt(P(1), T(`${String(i + 1).padStart(2, "0")}:00`));
        const [edited, cancelled] = await Promise.all([
          settle(c1.query(SQL, args(a, owner().practitionerId, { duration: 30, service: svc30 }))),
          settle(c2.query(CANCEL, cancelArgs(a))),
        ]);
        const tag = `round ${i}: ${JSON.stringify([edited, cancelled])}`;
        for (const o of [edited, cancelled]) if ("code" in o) expect(o.code, tag).toBe("40P01");
        const after = await row(a.id);
        const editWon = "result" in edited && edited.result === "edited";
        expect(after.status, tag).toBe("code" in cancelled ? "confirmed" : "cancelled");
        expect(after.d, tag).toBe(editWon ? 30 : 15);
        expect(await audits(a.id), tag).toHaveLength(editWon ? 1 : 0);
      }
    } finally {
      await c1.end();
      await c2.end();
    }
  });
});
