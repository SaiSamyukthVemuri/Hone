import { afterAll, describe, expect, it } from "vitest";
import { PostgrestClient } from "@supabase/postgrest-js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { adminQuery, closePool } from "./helpers/harness";
import { getAvailableSlots } from "@/lib/booking/slots";
import { E2E_SUPABASE_URL, E2E_SERVICE_ROLE_KEY } from "../../e2e/helpers/local-env";
import { randomUUID } from "node:crypto";

const supabase = new PostgrestClient(`${E2E_SUPABASE_URL}/rest/v1`, {
  headers: {
    apikey: E2E_SERVICE_ROLE_KEY,
    Authorization: `Bearer ${E2E_SERVICE_ROLE_KEY}`,
  },
}) as unknown as SupabaseClient;

const hash64 = () => (randomUUID() + randomUUID()).replace(/-/g, "");

type Fixture = {
  studioId: string;
  ownerId: string;
  otherPractId: string;
  clientId: string;
  serviceId: string;
  originalId: string;
  tz: string;
  buffer: number;
  duration: number;
  capacity: boolean;
};

async function seed(
  label: string,
  opts: {
    tz?: string;
    buffer?: number;
    duration?: number;
    capacity?: boolean;
    open?: string;
    close?: string;
  } = {},
): Promise<Fixture> {
  const studioId = randomUUID();
  const userId = randomUUID();
  const ownerId = randomUUID();
  const otherUser = randomUUID();
  const otherPractId = randomUUID();
  const clientId = randomUUID();
  const serviceId = randomUUID();
  const originalId = randomUUID();
  const email = `${label}-${studioId.slice(0, 8)}@harness.local`;
  const tz = opts.tz ?? "America/Toronto";
  const buffer = opts.buffer ?? 15;
  const duration = opts.duration ?? 45;
  const capacity = opts.capacity ?? false;

  await adminQuery(`insert into auth.users (id, email) values ($1,$2)`, [userId, email]);
  await adminQuery(`insert into auth.users (id, email) values ($1,$2)`, [
    otherUser,
    `other-${studioId.slice(0, 8)}@harness.local`,
  ]);
  await adminQuery(
    `insert into public.studios
       (id, name, owner_email, timezone, buffer_minutes, slug,
        public_booking_horizon_months, practitioner_capacity_enabled)
     values ($1,$2,$3,$4,$5,$6,3,$7)`,
    [studioId, `Parity ${label}`, email, tz, buffer, `${label}-${studioId.slice(0, 8)}`, capacity],
  );
  await adminQuery(
    `insert into public.practitioners (id, studio_id, user_id, display_name, email, role, active)
     values ($1,$2,$3,'Owner',$4,'owner',true)`,
    [ownerId, studioId, userId, email],
  );
  await adminQuery(
    `insert into public.practitioners (id, studio_id, user_id, display_name, email, role, active)
     values ($1,$2,$3,'Other',$4,'practitioner',true)`,
    [otherPractId, studioId, otherUser, `other-${studioId.slice(0, 8)}@harness.local`],
  );
  await adminQuery(`insert into public.clients (id, studio_id, name, email) values ($1,$2,'C',$3)`, [
    clientId,
    studioId,
    `c-${studioId.slice(0, 8)}@harness.local`,
  ]);
  await adminQuery(
    `insert into public.services (id, studio_id, name, default_duration_minutes, active)
     values ($1,$2,'S',$3,true)`,
    [serviceId, studioId, duration],
  );
  await adminQuery(
    `insert into public.studio_availability_default
       (studio_id, day_of_week, is_open, open_time, close_time, practitioner_id)
     select $1, g, true, $2, $3, null from generate_series(0,6) g`,
    [studioId, opts.open ?? "09:00", opts.close ?? "17:00"],
  );

  return { studioId, ownerId, otherPractId, clientId, serviceId, originalId, tz, buffer, duration, capacity };
}

async function appointment(
  f: Fixture,
  id: string,
  startIso: string,
  minutes: number,
  practitionerId?: string,
): Promise<void> {
  await adminQuery(
    `insert into public.appointments
       (id, studio_id, practitioner_id, client_id, service_id, starts_at, ends_at,
        duration_minutes, status, cancellation_token_hash)
     values ($1,$2,$3,$4,$5,$6, $6::timestamptz + make_interval(mins => $7), $7,
             'confirmed', $8)`,
    [id, f.studioId, practitionerId ?? f.ownerId, f.clientId, f.serviceId, startIso, minutes, hash64()],
  );
}

async function tsCandidates(f: Fixture, localDate: string): Promise<string[]> {
  const slots = await getAvailableSlots(
    supabase,
    {
      id: f.studioId,
      timezone: f.tz,
      default_appointment_duration_minutes: 60,
      buffer_minutes: f.buffer,
      practitioner_capacity_enabled: f.capacity,
    },
    localDate,
    f.duration,
    { sourceKind: "appointment", sourceId: f.originalId },
    f.capacity ? f.ownerId : null,
  );
  return slots.map((s) => new Date(s.start).toISOString()).sort();
}

async function sqlCandidates(f: Fixture, localDate: string): Promise<string[]> {
  const r = await adminQuery(
    `select c from public.public_reschedule_slot_candidates($1,$2::date,$3,$4,$5) c order by c`,
    [f.studioId, localDate, f.duration, f.originalId, f.capacity ? f.ownerId : null],
  );
  return r.rows.map((row: { c: string }) => new Date(row.c).toISOString()).sort();
}

async function expectParity(f: Fixture, localDate: string): Promise<string[]> {
  const [ts, sql] = await Promise.all([tsCandidates(f, localDate), sqlCandidates(f, localDate)]);
  expect(sql).toEqual(ts);
  return ts;
}

function localDay(days: number, tz: string): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + days);
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}

afterAll(async () => {
  await closePool();
});

describe("0171 reschedule slot parity — empty day", () => {
  it("agrees on the opening anchor + hourly fallback family", async () => {
    const f = await seed("empty");
    const day = localDay(20, f.tz);
    const set = await expectParity(f, day);
    expect(set.length).toBe(8);
  });
});

describe("0171 reschedule slot parity — the ORIGINAL reservation exclusion", () => {
  it("agrees that the original's own interval is offered again", async () => {
    const f = await seed("exclusion");
    const day = localDay(21, f.tz);
    const r = await adminQuery(
      `select public.public_booking_local_to_utc($1::date, '11:00'::time, $2) as t`,
      [day, f.tz],
    );
    const originalStart = new Date(r.rows[0].t).toISOString();
    await appointment(f, f.originalId, originalStart, f.duration);

    const set = await expectParity(f, day);
    expect(set).toContain(originalStart);
  });

  it("is observable in the candidate-generation loop (off-grid original)", async () => {
    const f = await seed("offgridexcl", { buffer: 25, duration: 50 });
    const day = localDay(33, f.tz);
    const r = await adminQuery(
      `select public.public_booking_local_to_utc($1::date, '11:20'::time, $2) as t`,
      [day, f.tz],
    );
    const originalStart = new Date(r.rows[0].t).toISOString();
    await appointment(f, f.originalId, originalStart, 50);

    const set = await expectParity(f, day);

    const spuriousForward = new Date(
      new Date(originalStart).getTime() + (50 + 25) * 60_000,
    ).toISOString();
    const spuriousBackward = new Date(
      new Date(originalStart).getTime() - (50 + 25) * 60_000,
    ).toISOString();
    expect(set).not.toContain(spuriousForward);
    expect(set).not.toContain(spuriousBackward);
  });

  it("agrees that ANOTHER appointment's reservation still blocks", async () => {
    const f = await seed("otherblocks");
    const day = localDay(22, f.tz);
    const r = await adminQuery(
      `select public.public_booking_local_to_utc($1::date, '11:00'::time, $2) as t,
              public.public_booking_local_to_utc($1::date, '13:00'::time, $2) as u`,
      [day, f.tz],
    );
    const originalStart = new Date(r.rows[0].t).toISOString();
    const blockerStart = new Date(r.rows[0].u).toISOString();
    await appointment(f, f.originalId, originalStart, f.duration);
    await appointment(f, randomUUID(), blockerStart, f.duration);

    const set = await expectParity(f, day);
    expect(set).toContain(originalStart);
    expect(set).not.toContain(blockerStart);
  });

  it("agrees on the post-conflict and pre-conflict anchors around a blocker", async () => {
    const f = await seed("anchors", { buffer: 30 });
    const day = localDay(23, f.tz);
    const r = await adminQuery(
      `select public.public_booking_local_to_utc($1::date, '12:20'::time, $2) as t`,
      [day, f.tz],
    );
    const blockerStart = new Date(r.rows[0].t).toISOString();
    await appointment(f, randomUUID(), blockerStart, 50);

    const set = await expectParity(f, day);
    const forward = new Date(new Date(blockerStart).getTime() + (50 + 30) * 60_000).toISOString();
    const backward = new Date(
      new Date(blockerStart).getTime() - (f.duration + 30) * 60_000,
    ).toISOString();
    expect(set).toContain(forward);
    expect(set).toContain(backward);
  });
});

describe("0171 reschedule slot parity — capacity ON", () => {
  it("agrees when capacity is ON with practitioner-scoped reservations", async () => {
    const f = await seed("capon", { capacity: true });
    const day = localDay(24, f.tz);
    const r = await adminQuery(
      `select public.public_booking_local_to_utc($1::date, '11:00'::time, $2) as t,
              public.public_booking_local_to_utc($1::date, '13:00'::time, $2) as u`,
      [day, f.tz],
    );
    const originalStart = new Date(r.rows[0].t).toISOString();
    const otherStart = new Date(r.rows[0].u).toISOString();
    await appointment(f, f.originalId, originalStart, f.duration, f.ownerId);
    await appointment(f, randomUUID(), otherStart, f.duration, f.otherPractId);

    const set = await expectParity(f, day);
    expect(set).toContain(originalStart);
    expect(set).toContain(otherStart);
  });

  it("agrees when capacity is ON and the practitioner has a scoped availability window", async () => {
    const f = await seed("capscoped", { capacity: true });
    const day = localDay(25, f.tz);
    await adminQuery(
      `insert into public.studio_availability_default
         (studio_id, day_of_week, is_open, open_time, close_time, practitioner_id)
       values ($1, extract(dow from $2::date)::int, true, '10:00', '12:00', $3)`,
      [f.studioId, day, f.ownerId],
    );
    const set = await expectParity(f, day);
    expect(set.length).toBe(2);
  });

  it("agrees that a studio-wide OVERRIDE beats a practitioner-scoped DEFAULT", async () => {
    const f = await seed("overrideprec", { capacity: true });
    const day = localDay(26, f.tz);
    await adminQuery(
      `insert into public.studio_availability_default
         (studio_id, day_of_week, is_open, open_time, close_time, practitioner_id)
       values ($1, extract(dow from $2::date)::int, true, '10:00', '12:00', $3)`,
      [f.studioId, day, f.ownerId],
    );
    await adminQuery(
      `insert into public.studio_availability_overrides
         (studio_id, effective_date, is_open, open_time, close_time, practitioner_id)
       values ($1,$2,true,'14:00','17:00',null)`,
      [f.studioId, day],
    );
    const set = await expectParity(f, day);
    expect(set.length).toBe(3);
  });
});

describe("0171 reschedule slot parity — capacity OFF ignores current roster state", () => {
  it("offers the same slots when the preserved practitioner is INACTIVE, and the validator clears one", async () => {
    const f = await seed("offinactive-parity");
    const day = localDay(34, f.tz);
    const r = await adminQuery(
      `select public.public_booking_local_to_utc($1::date, '11:00'::time, $2) as t`,
      [day, f.tz],
    );
    const originalStart = new Date(r.rows[0].t).toISOString();
    await appointment(f, f.originalId, originalStart, f.duration);

    await adminQuery(`update public.practitioners set active = false where id = $1`, [f.ownerId]);

    const set = await expectParity(f, day);
    expect(set.length).toBeGreaterThan(0);

    const offered = set[0];
    const verdict = await adminQuery(
      `select public.validate_public_reschedule_slot($1,$2,$3,$4::timestamptz,
                $4::timestamptz + make_interval(mins => $5), $6) as v`,
      [f.studioId, f.ownerId, f.serviceId, offered, f.duration, f.originalId],
    );
    expect(verdict.rows[0].v).toBe("ok");
  });

  it("offers the same slots when the preserved practitioner is INELIGIBLE for the service", async () => {
    const f = await seed("offineligible-parity");
    const day = localDay(35, f.tz);

    await adminQuery(
      `insert into public.service_practitioners (studio_id, service_id, practitioner_id)
       values ($1,$2,$3) on conflict do nothing`,
      [f.studioId, f.serviceId, f.otherPractId],
    );
    await adminQuery(
      `delete from public.service_practitioners where service_id = $1 and practitioner_id = $2`,
      [f.serviceId, f.ownerId],
    );

    const set = await expectParity(f, day);
    expect(set.length).toBeGreaterThan(0);

    const verdict = await adminQuery(
      `select public.validate_public_reschedule_slot($1,$2,$3,$4::timestamptz,
                $4::timestamptz + make_interval(mins => $5), $6) as v`,
      [f.studioId, f.ownerId, f.serviceId, set[0], f.duration, f.originalId],
    );
    expect(verdict.rows[0].v).toBe("ok");
  });

  it("capacity ON still refuses the same inactive practitioner (contrast)", async () => {
    const f = await seed("oninactive-parity", { capacity: true });
    const day = localDay(36, f.tz);
    const set = await expectParity(f, day);
    expect(set.length).toBeGreaterThan(0);

    await adminQuery(`update public.practitioners set active = false where id = $1`, [f.ownerId]);
    const verdict = await adminQuery(
      `select public.validate_public_reschedule_slot($1,$2,$3,$4::timestamptz,
                $4::timestamptz + make_interval(mins => $5), $6) as v`,
      [f.studioId, f.ownerId, f.serviceId, set[0], f.duration, f.originalId],
    );
    expect(verdict.rows[0].v).toBe("invalid_practitioner");
  });
});

describe("0171 reschedule slot parity — closed days and blockouts", () => {
  it("agrees on a closed weekday (both empty)", async () => {
    const f = await seed("closed");
    const day = localDay(27, f.tz);
    await adminQuery(
      `update public.studio_availability_default set is_open = false
        where studio_id = $1 and day_of_week = extract(dow from $2::date)::int`,
      [f.studioId, day],
    );
    const set = await expectParity(f, day);
    expect(set).toHaveLength(0);
  });

  it("agrees on a full-day blockout (both empty)", async () => {
    const f = await seed("blockout");
    const day = localDay(28, f.tz);
    await adminQuery(
      `insert into public.studio_blockouts (studio_id, starts_on, ends_on, reason)
       values ($1,$2,$2,'closed')`,
      [f.studioId, day],
    );
    const set = await expectParity(f, day);
    expect(set).toHaveLength(0);
  });

  it("agrees that a timed block is protected to its RAW end (no buffer widening)", async () => {
    const f = await seed("timedblock", { buffer: 30 });
    const day = localDay(29, f.tz);
    const r = await adminQuery(
      `select public.public_booking_local_to_utc($1::date, '12:00'::time, $2) as t`,
      [day, f.tz],
    );
    const blockStart = new Date(r.rows[0].t).toISOString();
    const blockEnd = new Date(new Date(blockStart).getTime() + 60 * 60_000).toISOString();
    await adminQuery(
      `insert into public.studio_calendar_reservations
         (studio_id, practitioner_id, resource_key, source_kind, source_id, starts_at, ends_at)
       values ($1, null, $1, 'timed_block', $2, $3, $4)`,
      [f.studioId, randomUUID(), blockStart, blockEnd],
    );
    const set = await expectParity(f, day);
    expect(set).toContain(blockEnd);
  });
});

describe("0171 reschedule slot parity — DST and timezones", () => {
  it.each([
    ["spring forward", "2027-03-14"],
    ["fall back", "2027-11-07"],
    ["ordinary day", "2027-06-15"],
  ])("agrees across %s in America/Toronto", async (_label, day) => {
    const f = await seed(`dst-${day}`, { tz: "America/Toronto" });
    await expectParity(f, day);
  });

  it.each([
    ["Asia/Kolkata (half-hour offset)", "Asia/Kolkata"],
    ["Australia/Adelaide (half-hour + southern DST)", "Australia/Adelaide"],
    ["Pacific/Chatham (45-minute offset)", "Pacific/Chatham"],
    ["Europe/Berlin", "Europe/Berlin"],
    ["UTC", "UTC"],
  ])("agrees in %s", async (_label, tz) => {
    const f = await seed(`tz-${tz.replace(/[^a-z]/gi, "")}`, { tz });
    const day = localDay(30, tz);
    await expectParity(f, day);
  });
});

describe("0171 reschedule slot parity — window edges", () => {
  it("agrees that the trailing buffer MAY spill past close", async () => {
    const f = await seed("spill", { buffer: 30, duration: 60, open: "09:00", close: "17:00" });
    const day = localDay(31, f.tz);
    const set = await expectParity(f, day);
    const r = await adminQuery(
      `select public.public_booking_local_to_utc($1::date, '16:00'::time, $2) as t`,
      [day, f.tz],
    );
    expect(set).toContain(new Date(r.rows[0].t).toISOString());
  });

  it("agrees when the window carries SECONDS on both bounds", async () => {
    const f = await seed("seconds", { open: "09:00:30", close: "17:00:45" });
    const day = localDay(32, f.tz);
    await expectParity(f, day);
  });
});
