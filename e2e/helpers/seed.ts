import { createHmac, randomUUID } from "node:crypto";
import { Client as PgClient } from "pg";
import {
  E2E_DB_URL,
  E2E_SUPABASE_URL,
  E2E_SERVICE_ROLE_KEY,
  E2E_WEB_SERVER_ENV,
} from "./local-env";
import { timezoneWithLocalMorning } from "./timezone";

// Seed helpers for the browser E2E lane (PR #227). Direct SQL against
// the LOCAL database only (E2E_DB_URL is loopback-only: the default stack, or an
// isolated one chosen together with E2E_SUPABASE_URL -- see local-env), plus
// the local GoTrue admin API for the auth user, so the practitioner
// account is a REAL auth user created through the invite path
// (pending_invitations -> handle_new_user trigger -> owner
// practitioner row): no runtime auth bypass anywhere.
//
// Every identifier is unique per run (e2e- prefix + random suffix).
// Cleanup is deliberately NOT attempted: the lane assumes a
// disposable local database (supabase db reset --local), which also
// respects the 0087 delete hardening.

export type E2eSeed = {
  runId: string;
  studioId: string;
  slug: string;
  studioName: string;
  ownerEmail: string;
  serviceName: string;
  clientName: string;
  clientEmail: string;
};

// 0171: exported so the public-reschedule-v2 spec can assert the DATABASE
// boundary (lineage, audits, acknowledgement, reservations) after driving the
// real form, rather than inferring it from UI copy alone.
export async function sql<T = Record<string, unknown>>(
  text: string,
  params: unknown[] = [],
  actorUserId?: string,
): Promise<T[]> {
  const client = new PgClient({ connectionString: E2E_DB_URL });
  await client.connect();
  try {
    if (actorUserId !== undefined) {
      if (!actorUserId) throw new Error("Synthetic clinical correction requires an actor");
      // Retain owner-only fixture authority; 0244 independently verifies the
      // real active practitioner behind this transaction-local auth identity.
      await client.query("begin");
      await client.query("select set_config('request.jwt.claims', $1, true)", [
        JSON.stringify({ sub: actorUserId, role: "authenticated" }),
      ]);
    }
    const result = await client.query(text, params);
    if (actorUserId !== undefined) await client.query("commit");
    return result.rows as T[];
  } catch (error) {
    if (actorUserId !== undefined) await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    await client.end();
  }
}

// Only fixtures exercising the saved Classic layout opt in. New practitioners
// otherwise have no preference and must receive the application default.
export function syntheticClassicView() {
  return { user_metadata: { charting_view: "current" } };
}

/**
 * Switches the Front Desk on for a studio with `seats` receptionist seats, as the platform admin commands would (0390). Since 0390 a receptionist cannot
 * be invited, accepted, reactivated or act without it, so seedE2eStudio does it for every fixture studio.
 */
export async function enableFrontDeskForE2e(studioId: string, seats = 5): Promise<void> {
  await sql(`update public.platform_rollouts set mode = 'pilot', updated_at = now() where key = 'front_desk' and mode = 'off'`);
  await sql(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ('front_desk', $1) on conflict do nothing`, [studioId]);
  await sql(
    `insert into public.studio_front_desk_seats (studio_id, seats, source, reason, granted_by_admin)
     values ($1, $2, 'pilot', 'fixture: synthetic test studio', 'fixture@harness.local')`,
    [studioId, seats],
  );
}

// Only fixtures exercising the saved Classic layout opt in. New practitioners
// otherwise have no preference and must receive the application default.
export function syntheticClassicView() {
  return { user_metadata: { charting_view: "current" } };
}

export async function seedE2eStudio(
  studioId: string = randomUUID(),
  options: { chartingView?: "current" } = {},
): Promise<E2eSeed> {
  const runId = randomUUID().slice(0, 8);
  const slug = `e2e-studio-${runId}`;
  const studioName = `E2E Studio ${runId}`;
  const ownerEmail = `e2e-owner-${runId}@harness.local`;
  const serviceName = `E2E Consultation ${runId}`;
  const clientName = `E2E Client ${runId}`;
  const clientEmail = `e2e-client-${runId}@harness.local`;

  // Studio: buffer 0 so slot math in the test is exact; a local-
  // morning timezone so today always has slots (see
  // ./timezone.ts); confirmation emails ON so the
  // booking flow exercises its real path (Resend has a dummy key,
  // the send fails gracefully, and the booking still succeeds by
  // design).
  await sql(
    `insert into public.studios
       (id, name, owner_email, slug, timezone, buffer_minutes,
        default_appointment_duration_minutes)
     values ($1, $2, $3, $4, $5, 0, 30)`,
    [studioId, studioName, ownerEmail, slug, timezoneWithLocalMorning()],
  );

  // Weekly availability: open every day with a wide window so the
  // booking page has slots no matter which weekday the run lands on.
  await sql(
    `insert into public.studio_availability_default
       (studio_id, day_of_week, is_open, open_time, close_time)
     select $1, d, true, '06:00', '22:00' from generate_series(0, 6) d`,
    [studioId],
  );

  // One active consultation service: the public NEW-client booking
  // path offers consultation services only.
  await sql(
    `insert into public.services
       (studio_id, name, modality, default_duration_minutes, price_cents, active)
     values ($1, $2, 'consultation', 30, 0, true)`,
    [studioId, serviceName],
  );

  // Owner invitation + a REAL local GoTrue auth user. handle_new_user is a
  // no-op (migration 0141) — provisioning + acceptance now happen at sign-in —
  // so the test fixture provisions the fully-onboarded owner DIRECTLY (genuine
  // current-version acceptance stamps) and marks the invitation accepted, which
  // is equivalent to completing the acceptance flow.
  await sql(
    `insert into public.pending_invitations (studio_id, email, role, display_name)
     values ($1, $2, 'owner', $3)`,
    [studioId, ownerEmail, `E2E Owner ${runId}`],
  );
  const response = await fetch(`${E2E_SUPABASE_URL}/auth/v1/admin/users`, {
    method: "POST",
    headers: {
      apikey: E2E_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${E2E_SERVICE_ROLE_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      email: ownerEmail, email_confirm: true,
      ...(options.chartingView ? syntheticClassicView() : {}),
    }),
  });
  if (!response.ok) {
    throw new Error(
      `local GoTrue admin createUser failed: ${response.status} ${await response.text()}`,
    );
  }
  const created = (await response.json()) as { id: string };
  await sql(
    `insert into public.practitioners
       (studio_id, user_id, display_name, email, role, active,
        terms_accepted_at, terms_version, privacy_accepted_at, privacy_version)
     values ($1, $2, $3, $4, 'owner', true,
             now(), '2026-05-22', now(), '2026-05-22')`,
    [studioId, created.id, `E2E Owner ${runId}`, ownerEmail],
  );
  await sql(
    `update public.pending_invitations set status = 'accepted', accepted_at = now()
      where studio_id = $1 and lower(email) = lower($2)`,
    [studioId, ownerEmail],
  );
  const practitioner = await sql<{ id: string; role: string }>(
    `select id, role from public.practitioners where studio_id = $1`,
    [studioId],
  );
  if (practitioner.length !== 1 || practitioner[0].role !== "owner") {
    throw new Error("seed failed: owner practitioner was not provisioned");
  }
  await enableFrontDeskForE2e(studioId);

  return {
    runId,
    studioId,
    slug,
    studioName,
    ownerEmail,
    serviceName,
    clientName,
    clientEmail,
  };
}

// Seed a NON-OWNER practitioner (role 'practitioner') for an existing studio: a
// pending_invitation + a real local GoTrue user, so the 0081 handle_new_user
// trigger creates the member practitioner. Used to prove owner-only surfaces deny
// non-owners. Returns the login email.
export async function seedE2eMember(
  seed: E2eSeed,
  // A fake-Resend mode prefix for the member's address (e.g. "success+"). The
  // lane defaults the fake to `reject`, so a spec that needs the member's mail
  // ACCEPTED asks for it here. Default: nothing, exactly as before.
  options: { recipientModePrefix?: string; chartingView?: "current" } = {},
): Promise<{ email: string; displayName: string; practitionerId: string }> {
  const uniq = randomUUID().slice(0, 8);
  const email = `${options.recipientModePrefix ?? ""}e2e-member-${seed.runId}-${uniq}@harness.local`;
  const displayName = `E2E Member ${uniq}`;
  await sql(
    `insert into public.pending_invitations (studio_id, email, role, display_name)
     values ($1, $2, 'practitioner', $3)`,
    [seed.studioId, email, displayName],
  );
  const response = await fetch(`${E2E_SUPABASE_URL}/auth/v1/admin/users`, {
    method: "POST",
    headers: {
      apikey: E2E_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${E2E_SERVICE_ROLE_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      email, email_confirm: true,
      ...(options.chartingView ? syntheticClassicView() : {}),
    }),
  });
  if (!response.ok) {
    throw new Error(
      `local GoTrue admin createUser (member) failed: ${response.status} ${await response.text()}`,
    );
  }
  // handle_new_user is a no-op (0141); provision the member directly for the
  // fixture and accept the invitation (equivalent to completing acceptance).
  const created = (await response.json()) as { id: string };
  await sql(
    `insert into public.practitioners
       (studio_id, user_id, display_name, email, role, active,
        terms_accepted_at, terms_version, privacy_accepted_at, privacy_version)
     values ($1, $2, $3, $4, 'practitioner', true,
             now(), '2026-05-22', now(), '2026-05-22')`,
    [seed.studioId, created.id, `E2E Member ${uniq}`, email],
  );
  await sql(
    `update public.pending_invitations set status = 'accepted', accepted_at = now()
      where studio_id = $1 and lower(email) = lower($2)`,
    [seed.studioId, email],
  );
  const rows = await sql<{ role: string }>(
    `select pr.role from public.practitioners pr
       join auth.users u on u.id = pr.user_id
      where pr.studio_id = $1 and lower(u.email) = lower($2)`,
    [seed.studioId, email],
  );
  if (rows[0]?.role !== "practitioner") {
    throw new Error("seed failed: member practitioner was not provisioned");
  }
  const pr = await sql<{ id: string }>(
    `select pr.id from public.practitioners pr
       join auth.users u on u.id = pr.user_id
      where pr.studio_id = $1 and lower(u.email) = lower($2)`,
    [seed.studioId, email],
  );
  return { email, displayName, practitionerId: pr[0]!.id };
}

// PR B Part 2 — E2E helpers for the flag-ON owner schedule UI.
export async function setStudioCapacityEnabled(
  studioId: string,
  enabled: boolean,
): Promise<void> {
  // Runs as the local superuser, so the 0134 operator-only flag guard permits it.
  await sql(
    `update public.studios set practitioner_capacity_enabled = $2 where id = $1`,
    [studioId, enabled],
  );
}

// Part 4 Item 6 — the SECOND flag (0136): capacity ON alone still rejects new
// bookings (booking_paused). Enabling internal booking requires this too. The
// studios_capacity_booking_valid CHECK forbids cap=false+book=true, so enable the
// structural flag first.
export async function setStudioCapacityBookingEnabled(
  studioId: string,
  enabled: boolean,
): Promise<void> {
  await sql(
    `update public.studios set practitioner_capacity_booking_enabled = $2 where id = $1`,
    [studioId, enabled],
  );
}

// Migration 0152 (manual-override buffer): the studio's soft buffer/gap. The
// enforce_appointment_buffer trigger + validator read this LIVE value (not the
// per-row snapshot), so setting it here governs the buffer for every writer.
export async function setStudioBufferMinutes(
  studioId: string,
  minutes: number,
): Promise<void> {
  await sql(`update public.studios set buffer_minutes = $2 where id = $1`, [
    studioId,
    minutes,
  ]);
}

export async function seedStudioWideDefault(
  studioId: string,
  dayOfWeek: number,
  isOpen: boolean,
  openTime: string | null,
  closeTime: string | null,
): Promise<void> {
  await sql(
    `insert into public.studio_availability_default
       (studio_id, day_of_week, practitioner_id, is_open, open_time, close_time)
     values ($1, $2, null, $3, $4, $5)
     on conflict (studio_id, day_of_week, practitioner_id)
     do update set is_open = excluded.is_open, open_time = excluded.open_time, close_time = excluded.close_time`,
    [studioId, dayOfWeek, isOpen, openTime, closeTime],
  );
}

// Seeds a practitioner-scoped weekday row (requires the flag ON + active
// practitioner — the 0135 guard runs; this runs as superuser so RLS is bypassed
// but the guard still applies).
export async function seedPractitionerDefault(
  studioId: string,
  practitionerId: string,
  dayOfWeek: number,
  isOpen: boolean,
  openTime: string | null,
  closeTime: string | null,
): Promise<void> {
  await sql(
    `insert into public.studio_availability_default
       (studio_id, day_of_week, practitioner_id, is_open, open_time, close_time)
     values ($1, $2, $3, $4, $5, $6)
     on conflict (studio_id, day_of_week, practitioner_id)
     do update set is_open = excluded.is_open, open_time = excluded.open_time, close_time = excluded.close_time`,
    [studioId, dayOfWeek, practitionerId, isOpen, openTime, closeTime],
  );
}

export async function getPractitionerWeekday(
  studioId: string,
  practitionerId: string,
  dayOfWeek: number,
): Promise<{ is_open: boolean; open_time: string | null; close_time: string | null } | null> {
  const rows = await sql<{
    is_open: boolean;
    open_time: string | null;
    close_time: string | null;
  }>(
    `select is_open, open_time, close_time from public.studio_availability_default
      where studio_id = $1 and practitioner_id = $2 and day_of_week = $3`,
    [studioId, practitionerId, dayOfWeek],
  );
  return rows[0] ?? null;
}

// PR B 3E — scoped block / recurring-break contract helpers (Studio B spec).
export async function setPractitionerActive(
  practitionerId: string,
  active: boolean,
): Promise<void> {
  await sql(`update public.practitioners set active = $2 where id = $1`, [
    practitionerId,
    active,
  ]);
}

export async function setStudioTimeFormat(
  studioId: string,
  format: "12h" | "24h",
): Promise<void> {
  await sql(`update public.studios set time_format_preference = $2 where id = $1`, [
    studioId,
    format,
  ]);
}

// Part 4 Item 6 — the single seeded service for an E2E studio.
export async function getE2eServiceId(studioId: string): Promise<string> {
  const rows = await sql<{ id: string }>(
    `select id from public.services where studio_id = $1 limit 1`,
    [studioId],
  );
  return rows[0].id;
}

export async function seedServiceEligibility(
  studioId: string,
  serviceId: string,
  practitionerId: string,
): Promise<void> {
  await sql(
    `insert into public.service_practitioners (studio_id, service_id, practitioner_id)
     values ($1, $2, $3)
     on conflict on constraint service_practitioners_unique do nothing`,
    [studioId, serviceId, practitionerId],
  );
}

// Item 7: seed a FUTURE confirmed appointment at a studio-local time today (the
// e2e studio's timezone is chosen so "today" is local morning → an afternoon time
// is future). Returns the appointment id.
export async function seedFutureAppointmentAt(
  studioId: string,
  practitionerId: string,
  clientId: string,
  tz: string,
  localHHMM: string,
): Promise<string> {
  const rows = await sql<{ startu: string; endu: string }>(
    `select (to_char((now() at time zone $1)::date, 'YYYY-MM-DD') || ' ' || $2)::timestamp at time zone $1 as startu,
            ((to_char((now() at time zone $1)::date, 'YYYY-MM-DD') || ' ' || $2)::timestamp + interval '60 min') at time zone $1 as endu`,
    [tz, localHHMM],
  );
  const startIso = new Date(rows[0].startu).toISOString();
  const endIso = new Date(rows[0].endu).toISOString();
  return seedConfirmedAppointment(studioId, practitionerId, clientId, startIso, endIso);
}

export async function getStudioTimezone(studioId: string): Promise<string> {
  const rows = await sql<{ timezone: string }>(`select timezone from public.studios where id = $1`, [studioId]);
  return rows[0].timezone;
}

export async function getAppointmentAuditActions(appointmentId: string): Promise<string[]> {
  const rows = await sql<{ action: string }>(
    `select action from public.appointment_audit where appointment_id = $1 order by created_at`,
    [appointmentId],
  );
  return rows.map((r) => r.action);
}

export async function getOwnerPractitionerId(studioId: string): Promise<string> {
  const rows = await sql<{ id: string }>(
    `select id from public.practitioners where studio_id = $1 and role = 'owner' limit 1`,
    [studioId],
  );
  return rows[0].id;
}

export async function getClientAppointmentsWithPractitioner(
  studioId: string,
  clientId: string,
): Promise<Array<{ id: string; practitioner_id: string | null; starts_at: string }>> {
  return sql(
    `select id, practitioner_id, starts_at from public.appointments
      where studio_id = $1 and client_id = $2 order by starts_at`,
    [studioId, clientId],
  );
}

export async function setStudioTimezone(studioId: string, tz: string): Promise<void> {
  await sql(`update public.studios set timezone = $2 where id = $1`, [studioId, tz]);
}

export async function getTimedBlockScopes(
  studioId: string,
): Promise<Array<{ id: string; practitioner_id: string | null }>> {
  return sql(
    `select id, practitioner_id from public.studio_timed_blocks where studio_id = $1 order by starts_at`,
    [studioId],
  );
}

// Query the EXACT new block by its unique marker (private note) + tenant/scope/
// interval, so an assertion can never pass because of a row from another test
// or a prior retry. Returns the matching rows (expect exactly one).
export async function getTimedBlocksByNote(
  studioId: string,
  note: string,
): Promise<
  Array<{
    id: string;
    practitioner_id: string | null;
    starts_at: string;
    ends_at: string;
    category: string;
  }>
> {
  return sql(
    `select id, practitioner_id, starts_at::text, ends_at::text, category
       from public.studio_timed_blocks
      where studio_id = $1 and private_note = $2
      order by starts_at`,
    [studioId, note],
  );
}

// Confirm an appointment is unchanged (interval + status) after a nearby block
// attempt — proves a rolled-back block write never touched the appointment.
export async function getAppointmentInterval(
  appointmentId: string,
): Promise<{ starts_at: string; ends_at: string; status: string } | null> {
  const rows = await sql<{ starts_at: string; ends_at: string; status: string }>(
    `select starts_at::text, ends_at::text, status from public.appointments where id = $1`,
    [appointmentId],
  );
  return rows[0] ?? null;
}

// resource_keys the given source materialized into the shadow (proves scoping).
export async function getSourceReservationKeys(
  sourceKind: string,
  sourceId: string,
): Promise<string[]> {
  const rows = await sql<{ resource_key: string }>(
    `select resource_key from public.studio_calendar_reservations
       where source_kind = $1 and source_id = $2 order by resource_key`,
    [sourceKind, sourceId],
  );
  return rows.map((r) => r.resource_key);
}

export async function getRecurringRuleScopes(
  studioId: string,
): Promise<Array<{ id: string; practitioner_id: string | null; active: boolean; label: string }>> {
  return sql(
    `select id, practitioner_id, active, label from public.studio_recurring_break_rules
       where studio_id = $1 order by created_at`,
    [studioId],
  );
}

// Seed an ACTIVE practitioner-scoped recurring rule directly (fires the guard,
// so the practitioner must be active at seed time).
export async function seedActiveScopedRule(
  studioId: string,
  practitionerId: string,
  label: string,
  days: number[],
  start: string,
  end: string,
): Promise<string> {
  const rows = await sql<{ id: string }>(
    `insert into public.studio_recurring_break_rules
       (id, studio_id, label, days_of_week, start_local_time, end_local_time, active, practitioner_id)
     values (gen_random_uuid(), $1, $2, $3::int[], $4, $5, true, $6) returning id`,
    [studioId, label, `{${days.join(",")}}`, start, end, practitionerId],
  );
  return rows[0]!.id;
}

// Seed a confirmed appointment for a practitioner (drives the shadow so a
// resource-aware conflict lookup has something to hit).
export async function seedConfirmedAppointment(
  studioId: string,
  practitionerId: string,
  clientId: string,
  startIso: string,
  endIso: string,
): Promise<string> {
  const rows = await sql<{ id: string }>(
    `insert into public.appointments
       (id, studio_id, client_id, practitioner_id, starts_at, ends_at, duration_minutes,
        buffer_minutes_snapshot, blocked_ends_at, status)
     values (gen_random_uuid(), $1, $3, $2, $4, $5, 60, 0, $5, 'confirmed') returning id`,
    [studioId, practitionerId, clientId, startIso, endIso],
  );
  return rows[0]!.id;
}

// PR #253: seed a NO-STUDIO auth user — a real local GoTrue user for an
// email with NO pending invitation. The 0081 handle_new_user trigger
// fires on creation, finds no invitation, and creates NOTHING (no studio,
// no practitioner). Used to prove the invite-only gate: this user can
// authenticate but must be redirected to /no-access, never the app shell.
export async function seedNoStudioAuthUser(): Promise<{ email: string }> {
  const runId = randomUUID().slice(0, 8);
  const email = `e2e-nostudio-${runId}@harness.local`;
  const response = await fetch(`${E2E_SUPABASE_URL}/auth/v1/admin/users`, {
    method: "POST",
    headers: {
      apikey: E2E_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${E2E_SERVICE_ROLE_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ email, email_confirm: true }),
  });
  if (!response.ok) {
    throw new Error(
      `local GoTrue admin createUser (no-studio) failed: ${response.status} ${await response.text()}`,
    );
  }
  // Sanity: invite-only handle_new_user must NOT have created a practitioner.
  const rows = await sql<{ count: string }>(
    `select count(*)::text as count from public.practitioners p
       join auth.users u on u.id = p.user_id
      where lower(u.email) = lower($1)`,
    [email],
  );
  if (rows[0]?.count !== "0") {
    throw new Error(
      "seed failed: an uninvited auth user unexpectedly has a practitioner row",
    );
  }
  return { email };
}

// PR #254: the internal New Studio Wizard operator. A REAL auth user whose
// email is in ADMIN_EMAILS (local-env.ts) so isAdmin() is true, but who is
// uninvited — so handle_new_user creates NO practitioner and they are a
// no-studio operator. The PR #254 middleware carve-out lets this admin reach
// /admin without a studio. Fixed (not run-scoped) email so it matches the
// allowlist; idempotent so Playwright retries don't fail on a duplicate.
export async function seedOperatorAuthUser(): Promise<{ email: string }> {
  const email = "e2e-operator@harness.local";
  const existing = await sql<{ count: string }>(
    `select count(*)::text as count from auth.users where lower(email) = lower($1)`,
    [email],
  );
  if (existing[0]?.count === "0") {
    const response = await fetch(`${E2E_SUPABASE_URL}/auth/v1/admin/users`, {
      method: "POST",
      headers: {
        apikey: E2E_SERVICE_ROLE_KEY,
        Authorization: `Bearer ${E2E_SERVICE_ROLE_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ email, email_confirm: true }),
    });
    if (!response.ok) {
      throw new Error(
        `local GoTrue admin createUser (operator) failed: ${response.status} ${await response.text()}`,
      );
    }
  }
  // The operator is uninvited -> handle_new_user must NOT have created a
  // practitioner (they reach /admin via the isAdmin carve-out, not a studio).
  const rows = await sql<{ count: string }>(
    `select count(*)::text as count from public.practitioners p
       join auth.users u on u.id = p.user_id
      where lower(u.email) = lower($1)`,
    [email],
  );
  if (rows[0]?.count !== "0") {
    throw new Error(
      "seed failed: the operator unexpectedly has a practitioner row",
    );
  }
  return { email };
}

// Reads the persisted weekly default availability rows (studio-wide +
// per-practitioner). Used by the PR-B availability-save compatibility contract
// to assert the real server action actually persisted through PostgREST.
export async function getStudioWeeklyDefaults(
  studioId: string,
): Promise<
  Array<{
    day_of_week: number;
    is_open: boolean;
    open_time: string | null;
    close_time: string | null;
    practitioner_id: string | null;
  }>
> {
  return sql(
    `select day_of_week, is_open, open_time, close_time, practitioner_id
       from public.studio_availability_default
      where studio_id = $1
      order by day_of_week`,
    [studioId],
  );
}

// --- Existing-user invitation reconciliation (migration 0141) helpers -------

// Create a REAL local GoTrue auth user (an "existing Hone account") with no
// membership. Returns the auth user id.
export async function createLocalAuthUser(email: string): Promise<string> {
  const response = await fetch(`${E2E_SUPABASE_URL}/auth/v1/admin/users`, {
    method: "POST",
    headers: {
      apikey: E2E_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${E2E_SERVICE_ROLE_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ email, email_confirm: true }),
  });
  if (!response.ok) {
    throw new Error(
      `createLocalAuthUser failed: ${response.status} ${await response.text()}`,
    );
  }
  const body = (await response.json()) as { id: string };
  return body.id;
}

// A minimal target studio (no linked owner practitioner) for an invitation.
export async function insertBareStudio(
  label: string,
  ownerEmail?: string,
): Promise<{ studioId: string; slug: string; name: string; ownerEmail: string }> {
  const runId = randomUUID().slice(0, 8);
  const studioId = randomUUID();
  const slug = `e2e-${label}-${runId}`;
  const name = `E2E ${label} ${runId}`;
  // The owner_email drives the fake-Resend per-recipient mode control in the
  // welcome-email browser contracts (e.g. `reject+<id>@harness.local`).
  // THE DEFAULT ASKS FOR ACCEPTANCE, explicitly. The lane now defaults the fake
  // to `reject` so specs documenting a degraded path actually get one
  // (HONE_E2E_FAKE_RESEND_DEFAULT_MODE in e2e/helpers/local-env.ts), and every
  // unprefixed caller here expects the OPPOSITE: `insertBareStudio` is the
  // welcome-email contracts' seam, and their success, in-progress and
  // retry-then-send cases all need the provider to ACCEPT. Prefixing the default
  // keeps every one of them behaving exactly as it did, while callers that pass
  // `reject+`/`throw+`/`failonce+`/`hold+` are untouched.
  const resolvedOwnerEmail =
    ownerEmail ?? `success+owner-${runId}@harness.local`;
  await sql(
    `insert into public.studios (id, name, owner_email, slug, timezone)
     values ($1, $2, $3, $4, $5)`,
    [studioId, name, resolvedOwnerEmail, slug, timezoneWithLocalMorning()],
  );
  return { studioId, slug, name, ownerEmail: resolvedOwnerEmail };
}

export async function insertPendingInvite(
  studioId: string,
  email: string,
  role: "owner" | "practitioner" = "practitioner",
): Promise<void> {
  await sql(
    `insert into public.pending_invitations (studio_id, email, role, display_name)
     values ($1, $2, $3, $4)`,
    [studioId, email, role, "E2E Invitee"],
  );
}

// A practitioner row carrying CURRENT-version terms+privacy acceptance — the
// reusable evidence the reconcile RPC copies. `active` controls whether it also
// counts as a live membership (active=false = evidence only, 0 active studios).
export async function insertEvidenceMembership(
  userId: string,
  email: string,
  active: boolean,
): Promise<{ studioId: string }> {
  const { studioId } = await insertBareStudio("evidence");
  await sql(
    `insert into public.practitioners
       (studio_id, user_id, display_name, email, role, active,
        terms_accepted_at, terms_version, privacy_accepted_at, privacy_version)
     values ($1, $2, 'E2E Existing', $3, 'owner', $4,
             now(), '2026-05-22', now(), '2026-05-22')`,
    [studioId, userId, email, active],
  );
  return { studioId };
}

// Insert a practitioner membership into a SPECIFIC studio (e.g. to construct a
// conflicting membership held by another auth user under the invited email).
export async function insertMembershipInStudio(
  studioId: string,
  userId: string,
  email: string,
  active = true,
): Promise<void> {
  await sql(
    `insert into public.practitioners
       (studio_id, user_id, display_name, email, role, active,
        terms_accepted_at, terms_version, privacy_accepted_at, privacy_version)
     values ($1, $2, 'E2E', $3, 'owner', $4,
             now(), '2026-05-22', now(), '2026-05-22')`,
    [studioId, userId, email, active],
  );
}

// Read the welcome-email send status recorded on studio_onboarding, by slug
// (for the fake-Resend welcome-send browser contract).
export async function getWelcomeEmailStatusBySlug(
  slug: string,
): Promise<string | null> {
  const rows = await sql<{ welcome_email_status: string }>(
    `select o.welcome_email_status
       from public.studio_onboarding o
       join public.studios s on s.id = o.studio_id
      where s.slug = $1`,
    [slug],
  );
  return rows[0]?.welcome_email_status ?? null;
}

// Fuller welcome-email attempt state (status machine + attempt id + timestamps)
// for the fake-Resend browser contracts that assert single-attempt / retry /
// no-duplicate behaviour.
export async function getWelcomeEmailStateByStudio(studioId: string): Promise<{
  status: string;
  attemptId: string | null;
  lastAttemptedAt: string | null;
  lastSentAt: string | null;
} | null> {
  const rows = await sql<{
    welcome_email_status: string;
    welcome_email_attempt_id: string | null;
    welcome_email_last_attempted_at: string | null;
    welcome_email_last_sent_at: string | null;
  }>(
    `select welcome_email_status, welcome_email_attempt_id,
            welcome_email_last_attempted_at, welcome_email_last_sent_at
       from public.studio_onboarding where studio_id = $1`,
    [studioId],
  );
  const r = rows[0];
  return r
    ? {
        status: r.welcome_email_status,
        attemptId: r.welcome_email_attempt_id,
        lastAttemptedAt: r.welcome_email_last_attempted_at,
        lastSentAt: r.welcome_email_last_sent_at,
      }
    : null;
}

// Force studio_onboarding into a LIVE 'sending' attempt (as if another caller
// owns the single-flight claim right now), so a resend through the admin UI
// observes the in-progress path instead of sending. Returns the attempt id.
export async function seedWelcomeEmailInProgress(
  studioId: string,
): Promise<string> {
  const attemptId = randomUUID();
  await sql(
    `insert into public.studio_onboarding
       (studio_id, welcome_email_status, welcome_email_attempt_id,
        welcome_email_last_attempted_at)
     values ($1, 'sending', $2, now())
     on conflict (studio_id) do update
       set welcome_email_status = 'sending',
           welcome_email_attempt_id = $2,
           welcome_email_last_attempted_at = now()`,
    [studioId, attemptId],
  );
  return attemptId;
}

// Count studios / pending invitations matching an owner email — proves a resend
// never duplicates the studio or its invitation.
export async function countStudiosByOwnerEmail(email: string): Promise<number> {
  const rows = await sql<{ count: string }>(
    `select count(*)::text as count from public.studios
      where lower(owner_email) = lower($1)`,
    [email],
  );
  return Number(rows[0]?.count ?? "0");
}

export async function countPendingInvitesForStudio(
  studioId: string,
): Promise<number> {
  const rows = await sql<{ count: string }>(
    `select count(*)::text as count from public.pending_invitations
      where studio_id = $1`,
    [studioId],
  );
  return Number(rows[0]?.count ?? "0");
}

// Onboarding v2 (migration 0140). Toggle the studio-scoped kill-switch so the
// browser lane can exercise the guided wizard + pinned card. The direct SQL
// connection is not a browser role, so the operator-only guard trigger allows
// the flip (it only blocks anon/authenticated).
export async function setStudioOnboardingV2Enabled(
  studioId: string,
  enabled: boolean,
): Promise<void> {
  await sql(
    `update public.studios set onboarding_v2_enabled = $2 where id = $1`,
    [studioId, enabled],
  );
}

// Google Calendar — Phase A. Toggle the studio-scoped connection flag so the
// e2e can exercise the flag gate (card hidden when OFF, shown when ON).
export async function setStudioGoogleCalendarConnectionEnabled(
  studioId: string,
  enabled: boolean,
): Promise<void> {
  await sql(
    `update public.studios set google_calendar_connection_enabled = $2 where id = $1`,
    [studioId, enabled],
  );
}

// Toggle the OWNER practitioner's active flag — proves the inactive-practitioner
// server-side denial in the destination E2E.
export async function setE2eOwnerActive(studioId: string, active: boolean): Promise<void> {
  await sql(
    `update public.practitioners set active = $2 where studio_id = $1 and role = 'owner'`,
    [studioId, active],
  );
}

// Read the owner connection's destination state (for E2E assertions of what the
// server actually stored). Returns null when no connection exists.
export async function getE2eOwnerConnectionState(
  studioId: string,
): Promise<{
  destination_mode: string | null;
  write_calendar_id: string | null;
  app_created_calendar_id: string | null;
  destination_ownership_validated_at: string | null;
  destination_provisioning_ambiguous_at: string | null;
  granted_scopes: string[];
} | null> {
  const rows = await sql<{
    destination_mode: string | null;
    write_calendar_id: string | null;
    app_created_calendar_id: string | null;
    destination_ownership_validated_at: string | null;
    destination_provisioning_ambiguous_at: string | null;
    granted_scopes: string[];
  }>(
    `select destination_mode, write_calendar_id, app_created_calendar_id,
            destination_ownership_validated_at, destination_provisioning_ambiguous_at, granted_scopes
       from public.calendar_connections
      where studio_id = $1 and connection_status <> 'disconnected'
      order by created_at desc limit 1`,
    [studioId],
  );
  return rows[0] ?? null;
}

// Dormancy assertions for the destination E2E: outbox + event-link counts.
export async function getE2eCalendarSyncCounts(): Promise<{ outbox: number; links: number }> {
  const outbox = await sql<{ n: string }>(`select count(*)::text as n from public.calendar_sync_outbox`);
  const links = await sql<{ n: string }>(`select count(*)::text as n from public.calendar_event_links`);
  return { outbox: Number(outbox[0]?.n ?? "0"), links: Number(links[0]?.n ?? "0") };
}

// Google Calendar — Phase B2.2. Seed a CONNECTED owner connection (+ a dummy
// encrypted secret so readiness sees a usable token) so the e2e can exercise the
// derived readiness rendering (Grant-event-access CTA vs ready) WITHOUT a live
// Google round-trip. The ciphertext is never decrypted for readiness (existence
// only), so a placeholder is fine.
export async function seedE2eGoogleConnection(
  studioId: string,
  grantedScopes: string[],
  // B2.4: optional destination. When 'existing_owned'/'dedicated_app_created' the
  // connection is seeded as a fully-configured destination (so readiness can reach
  // outbound_scope_ready with the matching event scope). Null = no destination.
  destinationMode: "existing_owned" | "dedicated_app_created" | null = null,
): Promise<void> {
  const owner = await sql<{ id: string }>(
    `select id from public.practitioners where studio_id = $1 and role = 'owner' limit 1`,
    [studioId],
  );
  const practitionerId = owner[0]?.id;
  const connId = randomUUID();
  const ownedValidatedAt = destinationMode === "existing_owned" ? new Date().toISOString() : null;
  const appCreatedId = destinationMode === "dedicated_app_created" ? "e2e-hone-appointments-cal" : null;
  const configuredAt = destinationMode ? new Date().toISOString() : null;
  await sql(
    `insert into public.calendar_connections
       (id, studio_id, practitioner_id, connection_status, granted_scopes, write_calendar_id, is_studio_calendar_owner, google_account_id, google_account_email,
        destination_mode, selected_calendar_display_name, app_created_calendar_id, destination_ownership_validated_at, destination_configured_at)
     values ($1,$2,$3,'connected',$4,'primary',true,'e2e-sub','e2e-google@example.com',
        $5,$6,$7,$8,$9)`,
    [connId, studioId, practitionerId, grantedScopes, destinationMode,
     destinationMode ? "Hone Appointments" : null, appCreatedId, ownedValidatedAt, configuredAt],
  );
  await sql(
    `insert into public.calendar_connection_secrets
       (connection_id, studio_id, encrypted_refresh_token, refresh_token_last4, encryption_key_version)
     values ($1,$2,'v1:1:iv:tag:ct','1234',1)`,
    [connId, studioId],
  );
}

// Emergency chip-loading fix. Seed a DRAFT electrolysis session with one entry
// whose observations live in the LEGACY `comments` field (observation_chips = [],
// as pre-0108 / legacy-form rows do), reproducing Chloe's exact data so the e2e
// can prove the chips now render as pills. Returns the client + session ids.
export async function seedE2eDraftSessionWithLegacyChipEntry(
  seed: E2eSeed,
  comments: string,
): Promise<{
  clientId: string;
  sessionId: string;
  blockId: string;
  entryId: string;
}> {
  const prac = (
    await sql<{ id: string }>(
      `select id from public.practitioners where studio_id = $1 and role = 'owner' limit 1`,
      [seed.studioId],
    )
  )[0];
  const clientId = randomUUID();
  const sessionId = randomUUID();
  const blockId = randomUUID();
  const entryId = randomUUID();
  const uniq = randomUUID().slice(0, 8);
  await sql(
    `insert into public.clients (id, studio_id, name, email) values ($1,$2,$3,$4)`,
    [clientId, seed.studioId, `Chip Client ${seed.runId}-${uniq}`, `e2e-chip-${seed.runId}-${uniq}@harness.local`],
  );
  await sql(
    `insert into public.sessions (id, studio_id, client_id, practitioner_id, modality) values ($1,$2,$3,$4,'electrolysis')`,
    [sessionId, seed.studioId, clientId, prac.id],
  );
  await sql(
    `insert into public.session_blocks (id, studio_id, session_id, primary_area) values ($1,$2,$3,'Chin')`,
    [blockId, seed.studioId, sessionId],
  );
  // observation_chips defaults to '[]' (0108); the chips are only in comments.
  await sql(
    `insert into public.electrolysis_entries (id, session_id, area, areas, block_id, comments)
     values ($1,$2,'Chin',array['Chin']::text[],$3,$4)`,
    [entryId, sessionId, blockId, comments],
  );
  return { clientId, sessionId, blockId, entryId };
}

// Read-back the stored observation_chips of a session's electrolysis entry —
// 'first' (earliest, edited by block-setup-form) or 'last' (newest, created by
// SimplifiedEntryForm). Ground truth for the chip save-cycle e2e.
export async function getEntryObservationChips(
  sessionId: string,
  which: "first" | "last" = "first",
): Promise<string[]> {
  const rows = await sql<{ observation_chips: string[] }>(
    `select observation_chips from public.electrolysis_entries
      where session_id = $1 and deleted_at is null
      order by created_at ${which === "first" ? "asc" : "desc"} limit 1`,
    [sessionId],
  );
  return rows[0]?.observation_chips ?? [];
}

// Seed a draft electrolysis session with a client and NO blocks. The charting
// page opens with the "Add settings block" form ready (blocks.length === 0).
export async function seedE2eDraftElectrolysisSession(
  seed: E2eSeed,
): Promise<{ clientId: string; sessionId: string }> {
  const prac = (
    await sql<{ id: string }>(
      `select id from public.practitioners where studio_id = $1 and role = 'owner' limit 1`,
      [seed.studioId],
    )
  )[0];
  const clientId = randomUUID();
  const sessionId = randomUUID();
  const uniq = randomUUID().slice(0, 8);
  await sql(
    `insert into public.clients (id, studio_id, name, email) values ($1,$2,$3,$4)`,
    [clientId, seed.studioId, `Area Client ${seed.runId}-${uniq}`, `e2e-area-${seed.runId}-${uniq}@harness.local`],
  );
  await sql(
    `insert into public.sessions (id, studio_id, client_id, practitioner_id, modality) values ($1,$2,$3,$4,'electrolysis')`,
    [sessionId, seed.studioId, clientId, prac.id],
  );
  return { clientId, sessionId };
}

// Count the live settings blocks on a session — used to prove the in-form copy
// persists NOTHING until the practitioner explicitly saves.
// 0157 whole-session copy: a client with a PREVIOUS session that has one saved
// treatment area (block + area + setup entry), plus an EMPTY today session. The
// copy panel renders on today's chart (empty + a prior session with areas).
export async function seedE2eClientWithPreviousAreas(
  seed: E2eSeed,
): Promise<{ clientId: string; todaySessionId: string; previousSessionId: string }> {
  const prac = (
    await sql<{ id: string }>(
      `select id from public.practitioners where studio_id = $1 and role = 'owner' limit 1`,
      [seed.studioId],
    )
  )[0];
  const clientId = randomUUID();
  const previousSessionId = randomUUID();
  const todaySessionId = randomUUID();
  const blockId = randomUUID();
  const uniq = randomUUID().slice(0, 8);
  await sql(
    `insert into public.clients (id, studio_id, name, email) values ($1,$2,$3,$4)`,
    [clientId, seed.studioId, `Copy Client ${seed.runId}-${uniq}`, `e2e-copy-${seed.runId}-${uniq}@harness.local`],
  );
  // Previous session (older started_at) with one saved area + setup.
  await sql(
    `insert into public.sessions (id, studio_id, client_id, practitioner_id, modality, started_at)
     values ($1,$2,$3,$4,'electrolysis','2026-01-01T10:00:00Z')`,
    [previousSessionId, seed.studioId, clientId, prac.id],
  );
  await sql(
    `insert into public.session_blocks (id, studio_id, session_id, sort_order, primary_area, side, mode, energy_level, minutes_performed, machine_frequency,
       probe_key, probe_brand, probe_material, probe_piece_type, probe_shank, probe_size_value, probe_length, probe_label)
     values ($1,$2,$3,1,'Chin','left','blend',10,15,'13.56 MHz',
       'sterex-gold-two-piece-f3-short','Sterex','Gold','Two-piece','F','3','Short','Sterex · Gold · Two-piece · F3 Short')`,
    [blockId, seed.studioId, previousSessionId],
  );
  await sql(
    `insert into public.session_block_areas (id, studio_id, session_block_id, area, laterality, display_order)
     values ($1,$2,$3,'Chin','left',0)`,
    [randomUUID(), seed.studioId, blockId],
  );
  await sql(
    `insert into public.electrolysis_entries (id, session_id, block_id, area, areas, mode, energy_level, minutes_performed, machine_frequency, thermolysis_intensity_percent, thermolysis_duration_seconds)
     values ($1,$2,$3,'Chin',array['Chin']::text[],'blend',10,15,'13.56 MHz',40,3)`,
    [randomUUID(), previousSessionId, blockId],
  );
  // Today's session (newer started_at), empty.
  await sql(
    `insert into public.sessions (id, studio_id, client_id, practitioner_id, modality, started_at)
     values ($1,$2,$3,$4,'electrolysis','2026-06-01T10:00:00Z')`,
    [todaySessionId, seed.studioId, clientId, prac.id],
  );
  return { clientId, todaySessionId, previousSessionId };
}

export async function getSessionBlockCount(sessionId: string): Promise<number> {
  const rows = await sql<{ n: string }>(
    `select count(*)::int as n from public.session_blocks
      where session_id = $1 and deleted_at is null`,
    [sessionId],
  );
  return Number(rows[0]?.n ?? 0);
}

// Read the persisted NEWEST live block (highest sort_order = the most recently
// saved area, i.e. the destination just created through the UI) + its primary
// entry, flattened, so a test can assert exactly what was saved (settings
// persisted, outcomes blank) as DB ground truth after a UI save + reload. Reads
// the NEWEST block deliberately — the earliest block is any pre-seeded source.
export async function getSavedBlockSetup(
  sessionId: string,
): Promise<Record<string, unknown> | null> {
  const blocks = await sql<Record<string, unknown>>(
    `select id, primary_area, mode, apilus_modality, energy_level, minutes_performed, machine_frequency,
            probe_key, tolerance_rating, reaction_type, reaction_notes,
            caution_for_next_session, caution_note, numbing_status, numbing_notes,
            probe_lot_number, probe_lot_confirmed
       from public.session_blocks
      where session_id = $1 and deleted_at is null
      order by sort_order desc limit 1`,
    [sessionId],
  );
  if (blocks.length === 0) return null;
  const block = blocks[0];
  const entries = await sql<Record<string, unknown>>(
    `select thermolysis_intensity_percent, thermolysis_duration_seconds,
            galvanic_ma, galvanic_duration_seconds, galvanic_intensity_percent, units_of_lye,
            pulse_count, pulse_delay_seconds, hairs_treated, comments, observation_chips
       from public.electrolysis_entries
      where block_id = $1 and deleted_at is null
      order by created_at asc limit 1`,
    [block.id],
  );
  // ALL live entries for the block (for Add-another-pass round-trip assertions).
  const allEntries = await sql<Record<string, unknown>>(
    `select thermolysis_intensity_percent, thermolysis_duration_seconds,
            galvanic_ma, galvanic_duration_seconds, galvanic_intensity_percent, units_of_lye,
            pulse_count, pulse_delay_seconds
       from public.electrolysis_entries
      where block_id = $1 and deleted_at is null
      order by created_at asc`,
    [block.id],
  );
  return { ...block, entry: entries[0] ?? null, entries: allEntries };
}

// Seed a saved thermolysis settings block (+ its primary entry with mode-gated
// machine readings) into an existing draft session, so the in-form "Copy
// settings from another area in this session" control has a source. Outcomes
// are left blank — this is a settings source, not a completed treatment.
export async function seedE2eChartedThermolysisBlock(
  seed: E2eSeed,
  sessionId: string,
  opts: {
    primaryArea: string;
    energyLevel: number;
    machineFrequency: string;
    thermolysisIntensityPercent: number;
    thermolysisDurationSeconds: number;
    pulseCount: number;
    // Minutes performed on the SOURCE block. Optional and defaulted so existing
    // callers are unchanged; a copy-settings test sets it to a distinctive value
    // so "the destination kept its own minutes" cannot pass by coincidence.
    minutesPerformed?: number;
  },
): Promise<{ blockId: string }> {
  const blockId = randomUUID();
  const minutes = opts.minutesPerformed ?? 12;
  await sql(
    `insert into public.session_blocks
       (id, studio_id, session_id, sort_order, primary_area, mode, energy_level,
        minutes_performed, machine_frequency, probe_key)
     values ($1,$2,$3,1,$4,'thermo',$5,$7,$6,'sterex-stainless-steel-two-piece-f2-short')`,
    [
      blockId,
      seed.studioId,
      sessionId,
      opts.primaryArea,
      opts.energyLevel,
      opts.machineFrequency,
      minutes,
    ],
  );
  await sql(
    `insert into public.electrolysis_entries
       (id, session_id, block_id, area, mode, energy_level, minutes_performed,
        machine_frequency, thermolysis_intensity_percent, thermolysis_duration_seconds,
        pulse_count, pulse_delay_seconds)
     values ($1,$2,$3,$4,'thermo',$5,$11,$6,$7,$8,$9,$10)`,
    [
      randomUUID(),
      sessionId,
      blockId,
      opts.primaryArea,
      opts.energyLevel,
      opts.machineFrequency,
      opts.thermolysisIntensityPercent,
      opts.thermolysisDurationSeconds,
      opts.pulseCount,
      opts.pulseCount > 1 ? 0.4 : null,
      minutes,
    ],
  );
  return { blockId };
}

// Seed a saved BLEND settings block (+ its primary entry) that carries a LEGACY
// galvanic_intensity_percent value, so tests can prove: (a) the in-form "Copy
// settings" control never resurrects that retired field into a new draft, and
// (b) an unrelated edit of this block preserves the stored value server-side.
// Outcomes are left blank — this is a settings/history source, not an outcome.
export async function seedE2eChartedBlendBlockWithGalvanicIntensity(
  seed: E2eSeed,
  sessionId: string,
  opts: {
    primaryArea: string;
    apilusModality?: string;
    energyLevel: number;
    machineFrequency: string;
    thermolysisIntensityPercent: number;
    thermolysisDurationSeconds: number;
    galvanicMa: number;
    galvanicDurationSeconds: number;
    unitsOfLye: number;
    galvanicIntensityPercent: number;
    pulseCount: number;
  },
): Promise<{ blockId: string }> {
  const blockId = randomUUID();
  await sql(
    `insert into public.session_blocks
       (id, studio_id, session_id, sort_order, primary_area, mode, apilus_modality,
        energy_level, minutes_performed, machine_frequency, probe_key)
     values ($1,$2,$3,1,$4,'blend',$5,$6,12,$7,'sterex-stainless-steel-two-piece-f2-short')`,
    [
      blockId,
      seed.studioId,
      sessionId,
      opts.primaryArea,
      opts.apilusModality ?? "Picoblend",
      opts.energyLevel,
      opts.machineFrequency,
    ],
  );
  await sql(
    `insert into public.electrolysis_entries
       (id, session_id, block_id, area, mode, apilus_modality, energy_level,
        minutes_performed, machine_frequency, thermolysis_intensity_percent,
        thermolysis_duration_seconds, galvanic_ma, galvanic_duration_seconds,
        galvanic_intensity_percent, units_of_lye, pulse_count, pulse_delay_seconds)
     values ($1,$2,$3,$4,'blend',$5,$6,12,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
    [
      randomUUID(),
      sessionId,
      blockId,
      opts.primaryArea,
      opts.apilusModality ?? "Picoblend",
      opts.energyLevel,
      opts.machineFrequency,
      opts.thermolysisIntensityPercent,
      opts.thermolysisDurationSeconds,
      opts.galvanicMa,
      opts.galvanicDurationSeconds,
      opts.galvanicIntensityPercent,
      opts.unitsOfLye,
      opts.pulseCount,
      opts.pulseCount > 1 ? 0.4 : null,
    ],
  );
  return { blockId };
}

// Seed a BARE settings block (mode set, NO electrolysis_entries row) so a test
// can drive the block EDIT form down the "first entry absent" branch of the
// update-area action (which INSERTS the first entry). Used to prove that branch
// stores galvanic_intensity_percent = NULL for a brand-new row.
export async function seedE2eBareBlock(
  seed: E2eSeed,
  sessionId: string,
  opts: { mode?: string } = {},
): Promise<{ blockId: string }> {
  const blockId = randomUUID();
  await sql(
    `insert into public.session_blocks (id, studio_id, session_id, sort_order, mode)
     values ($1,$2,$3,1,$4)`,
    [blockId, seed.studioId, sessionId, opts.mode ?? "blend"],
  );
  return { blockId };
}

// Read a SPECIFIC block's primary (earliest live) entry — DB ground truth for a
// block a test edits in place (getSavedBlockSetup reads the NEWEST block, so it
// can't target a pre-seeded source once a second block exists).
export async function getBlockPrimaryEntry(
  blockId: string,
): Promise<Record<string, unknown> | null> {
  const rows = await sql<Record<string, unknown>>(
    `select galvanic_intensity_percent, galvanic_ma, galvanic_duration_seconds,
            units_of_lye, thermolysis_intensity_percent, thermolysis_duration_seconds,
            pulse_count, comments
       from public.electrolysis_entries
      where block_id = $1 and deleted_at is null
      order by created_at asc limit 1`,
    [blockId],
  );
  return rows[0] ?? null;
}

// Count a specific block's live entries (to detect the first-entry-absent INSERT).
export async function getBlockEntryCount(blockId: string): Promise<number> {
  const rows = await sql<{ n: string }>(
    `select count(*)::int as n from public.electrolysis_entries
      where block_id = $1 and deleted_at is null`,
    [blockId],
  );
  return Number(rows[0]?.n ?? 0);
}

// Seed a probe row in the studio's sterilization inventory
// (record_keeping_sterile_items) so the charting probe-lot selector has an
// ACTIVE (or expired) candidate. expiryDate null = never expires.
// Chloe probe-lot auto-fill: seed a PRIOR charted settings block that records a
// probe lot the practitioner typed, with NO inventory link — i.e. exactly the
// shape a studio with no probe inventory accumulates. `probeKey` null + a
// `probeLabel` seeds the LEGACY free-text row the normalized-label fallback is
// for. Returns the block id.
export async function seedE2eChartedProbeLot(
  seed: E2eSeed,
  sessionId: string,
  opts: {
    lotNumber: string;
    probeKey?: string | null;
    probeLabel?: string | null;
    confirmed?: boolean;
    primaryArea?: string;
  },
): Promise<{ blockId: string }> {
  const blockId = randomUUID();
  await sql(
    `insert into public.session_blocks
       (id, studio_id, session_id, sort_order, primary_area, mode, energy_level,
        minutes_performed, machine_frequency, probe_key, probe_label,
        probe_lot_number, probe_lot_confirmed)
     values ($1,$2,$3,1,$4,'thermo',5,10,'27 MHz',$5,$6,$7,$8)`,
    [
      blockId,
      seed.studioId,
      sessionId,
      opts.primaryArea ?? "Chin",
      opts.probeKey ?? null,
      opts.probeLabel ?? null,
      opts.lotNumber,
      opts.confirmed ?? false,
    ],
  );
  return { blockId };
}

export async function seedE2eProbeInventoryItem(
  seed: E2eSeed,
  opts: {
    lotNumber: string;
    description?: string;
    manufacturer?: string;
    expiryDate?: string | null;
    // Migration 0155: the structured catalog probe this lot is FOR. A lot with
    // a probe_key is what makes it inventory-backed + probe-specific in
    // charting; NULL keeps it a plain (non-probe) sterile item.
    probeKey?: string | null;
  },
): Promise<{ itemId: string }> {
  const itemId = randomUUID();
  await sql(
    `insert into public.record_keeping_sterile_items
       (id, studio_id, date_purchased, item_description, manufacturer_name,
        amount_purchased, lot_number, expiry_date, probe_key)
     values ($1,$2, current_date, $3, $4, '1 box', $5, $6, $7)`,
    [
      itemId,
      seed.studioId,
      opts.description ?? "Sterex Gold F3 probe",
      opts.manufacturer ?? "Sterex",
      opts.lotNumber,
      opts.expiryDate === undefined ? null : opts.expiryDate,
      opts.probeKey ?? null,
    ],
  );
  return { itemId };
}

// Willow follow-up: seed an OVERDUE disinfectant record (record_keeping_disinfectants)
// so the Notification Centre computes its "Replace disinfectant now" operational
// alert. A far-past discard_due_date with no date_discarded is unambiguously
// overdue in any studio timezone. Returns the record id.
// Expire a probe inventory lot out-of-band, so a test can prove that a COPY
// preserves the lot text while dropping a link that is no longer valid.
export async function expireProbeInventoryItem(itemId: string): Promise<void> {
  await sql(
    `update public.record_keeping_sterile_items set expiry_date = '2000-01-01' where id = $1`,
    [itemId],
  );
}

export async function seedE2eOverdueDisinfectant(
  seed: E2eSeed,
  opts: { name?: string; discardDueDate?: string; datePrepared?: string } = {},
): Promise<{ recordId: string }> {
  const recordId = randomUUID();
  await sql(
    `insert into public.record_keeping_disinfectants
       (id, studio_id, date_prepared, disinfectant_name, discard_due_date)
     values ($1,$2,$3,$4,$5)`,
    [
      recordId,
      seed.studioId,
      opts.datePrepared ?? "2019-12-01",
      opts.name ?? "Barbicide E2E jar",
      opts.discardDueDate ?? "2020-01-01",
    ],
  );
  return { recordId };
}

// Read a disinfectant record's date_discarded (E2E ground truth for resolution).
export async function getDisinfectantDateDiscarded(
  recordId: string,
): Promise<string | null> {
  const rows = await sql<{ date_discarded: string | null }>(
    `select date_discarded from public.record_keeping_disinfectants where id = $1`,
    [recordId],
  );
  return rows[0]?.date_discarded ?? null;
}

// The LEGACY parent projection of a session's first live block. Global Search
// recall tests read this to prove a hit came from the structured child rows and
// not from the parent column happening to contain the query.
export async function getBlockPrimaryArea(
  sessionId: string,
): Promise<string | null> {
  const rows = await sql<{ primary_area: string | null }>(
    `select primary_area from public.session_blocks
      where session_id = $1 and deleted_at is null
      order by sort_order, created_at limit 1`,
    [sessionId],
  );
  return rows[0]?.primary_area ?? null;
}

// Seed a saved block WITH structured treatment areas (migration 0128), so a
// test can construct the exact shape Global Search recall depends on: a legacy
// `primary_area` that names only the FIRST area, plus child rows carrying the
// rest. Used for the cross-studio negative control, where the block must exist
// and be perfectly findable by its own studio — otherwise "no result" would
// prove nothing.
export async function seedE2eBlockWithStructuredAreas(
  seed: E2eSeed,
  sessionId: string,
  opts: {
    primaryArea: string;
    areas: Array<{ area: string; laterality: string }>;
    sortOrder?: number;
  },
): Promise<{ blockId: string }> {
  const blockId = randomUUID();
  await sql(
    `insert into public.session_blocks
       (id, studio_id, session_id, primary_area, sort_order)
     values ($1,$2,$3,$4,$5)`,
    [blockId, seed.studioId, sessionId, opts.primaryArea, opts.sortOrder ?? 0],
  );
  let order = 0;
  for (const a of opts.areas) {
    await sql(
      `insert into public.session_block_areas
         (id, session_block_id, studio_id, area, laterality, display_order)
       values ($1,$2,$3,$4,$5,$6)`,
      [randomUUID(), blockId, seed.studioId, a.area, a.laterality, order++],
    );
  }
  return { blockId };
}

// Retire a session to a LEGACY inactive state for search-exclusion tests.
// Two migration-0159 guards shape this: a session cannot be INSERTed as void,
// and once void it is archived and read-only — so it must be charted first and
// retired last. `deleted` is the ordinary soft delete.
export async function seedE2eInactivateSession(
  sessionId: string,
  how: { deleted?: boolean; recordStatus?: "void" },
): Promise<void> {
  if (how.deleted) {
    await sql(`update public.sessions set deleted_at = now() where id = $1`, [sessionId]);
  }
  if (how.recordStatus === "void") {
    // ONE simple-protocol query, so the three statements run as one implicit transaction: the guard is off only inside it and no other
    // connection, i.e. no other Playwright worker on this stack, ever sees it disabled. Separate calls committed the disable for everyone.
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(sessionId)) throw new Error(`not a session id: ${sessionId}`);
    await sql(
      `alter table public.sessions disable trigger sessions_guard_retired_finalization;
       update public.sessions set record_status = 'void' where id = '${sessionId}';
       alter table public.sessions enable trigger sessions_guard_retired_finalization;`,
    );
  }
}

// Seed a LEGACY single-area block (primary_area + block-level side, no child
// rows) so the e2e can prove legacy records still render their single area.
export async function seedE2eLegacyBlock(
  seed: E2eSeed,
  sessionId: string,
  opts: { primaryArea: string; side?: string | null; sortOrder?: number },
): Promise<{ blockId: string }> {
  const blockId = randomUUID();
  await sql(
    `insert into public.session_blocks
       (id, studio_id, session_id, primary_area, side, sort_order)
     values ($1,$2,$3,$4,$5,$6)`,
    [
      blockId,
      seed.studioId,
      sessionId,
      opts.primaryArea,
      opts.side ?? null,
      opts.sortOrder ?? 0,
    ],
  );
  return { blockId };
}

// Read the probe-lot snapshots saved on a session's (non-deleted) blocks.
export async function getSessionBlockProbeLots(
  sessionId: string,
): Promise<Array<string | null>> {
  const rows = await sql<{ probe_lot_number: string | null }>(
    `select probe_lot_number from public.session_blocks
      where session_id = $1 and deleted_at is null
      order by sort_order, created_at`,
    [sessionId],
  );
  return rows.map((r) => r.probe_lot_number);
}

// Mutate an inventory item's lot number out-of-band (simulates a later
// correction/reuse in Records), to prove a charted block's snapshot stays
// FROZEN across an unrelated edit (migration 0155, contract #7/#18).
export async function updateProbeInventoryLotNumber(
  itemId: string,
  newLot: string,
): Promise<void> {
  await sql(
    `update public.record_keeping_sterile_items set lot_number = $2 where id = $1`,
    [itemId, newLot],
  );
}

// Reclassify an inventory item's probe_key out-of-band (simulates a later
// correction in Records), to prove a historical block linked to it stays
// editable when its stored probe + link are unchanged (migration 0155, #3).
export async function updateProbeInventoryProbeKey(
  itemId: string,
  newProbeKey: string,
): Promise<void> {
  await sql(
    `update public.record_keeping_sterile_items set probe_key = $2 where id = $1`,
    [itemId, newProbeKey],
  );
}

// Read the durable inventory LINK + snapshot saved on a session's (non-deleted)
// blocks (migration 0155). Ground truth that a linked charting row stores BOTH
// the inventory item id and the immutable lot-number snapshot.
export async function getSessionBlockInventoryLinks(
  sessionId: string,
): Promise<Array<{ lot: string | null; itemId: string | null }>> {
  const rows = await sql<{
    probe_lot_number: string | null;
    probe_inventory_item_id: string | null;
  }>(
    `select probe_lot_number, probe_inventory_item_id from public.session_blocks
      where session_id = $1 and deleted_at is null
      order by sort_order, created_at`,
    [sessionId],
  );
  return rows.map((r) => ({
    lot: r.probe_lot_number,
    itemId: r.probe_inventory_item_id,
  }));
}

// Force a block's updated_at to a stale value out-of-band, to exercise the
// optimistic-concurrency conflict (stale_block_version) from a browser edit.
export async function bumpSessionBlockUpdatedAt(sessionId: string): Promise<void> {
  await sql(
    `update public.session_blocks
        set updated_at = now() + interval '1 second'
      where session_id = $1 and deleted_at is null`,
    [sessionId],
  );
}

// Read a session's structured block areas (migration 0128) for e2e ground truth.
// Returns "<area>|<laterality>" strings ordered by block + display_order.
// First block's minutes_performed for a session (null when unset). 0157 must
// leave copied blocks' minutes NULL (they are never copied).
export async function getFirstBlockMinutes(sessionId: string): Promise<number | null> {
  const rows = await sql<{ minutes_performed: number | null }>(
    `select minutes_performed from public.session_blocks
      where session_id = $1 and deleted_at is null
      order by sort_order, created_at limit 1`,
    [sessionId],
  );
  return rows[0]?.minutes_performed ?? null;
}

// First block row of a session (for asserting copied setup values).
export async function getFirstBlockRow(sessionId: string): Promise<{
  mode: string | null;
  energy_level: number | null;
  probe_key: string | null;
  minutes_performed: number | null;
  primary_area: string | null;
} | null> {
  const rows = await sql<{
    mode: string | null;
    energy_level: number | null;
    probe_key: string | null;
    minutes_performed: number | null;
    primary_area: string | null;
  }>(
    `select mode, energy_level, probe_key, minutes_performed, primary_area
       from public.session_blocks
      where session_id = $1 and deleted_at is null
      order by sort_order, created_at limit 1`,
    [sessionId],
  );
  return rows[0] ?? null;
}

// First entry row of a session's first block (for asserting copied readings).
export async function getFirstEntryRow(sessionId: string): Promise<{
  mode: string | null;
  galvanic_ma: number | null;
  thermolysis_intensity_percent: number | null;
} | null> {
  const rows = await sql<{
    mode: string | null;
    galvanic_ma: number | null;
    thermolysis_intensity_percent: number | null;
  }>(
    `select e.mode, e.galvanic_ma, e.thermolysis_intensity_percent
       from public.electrolysis_entries e
       join public.session_blocks b on b.id = e.block_id
      where b.session_id = $1 and b.deleted_at is null and e.deleted_at is null
      order by b.sort_order, e.created_at limit 1`,
    [sessionId],
  );
  return rows[0] ?? null;
}

// ---------------------------------------------------------------------------
// Repeat-client fast charting ("Start from last session").
// ---------------------------------------------------------------------------

// A repeat client whose PREVIOUS visit has TWO treatment areas with DIFFERENT
// settings, each carrying a full set of today's-facts values (minutes, hairs,
// notes, observation chips, tolerance, reaction), plus an EMPTY session for
// today. The fast path must bring the reusable setup of both areas forward and
// none of the outcomes.
export async function seedE2eRepeatClientTwoAreas(seed: E2eSeed): Promise<{
  clientId: string;
  todaySessionId: string;
  previousSessionId: string;
}> {
  const prac = (
    await sql<{ id: string }>(
      `select id from public.practitioners where studio_id = $1 and role = 'owner' limit 1`,
      [seed.studioId],
    )
  )[0];
  const clientId = randomUUID();
  const previousSessionId = randomUUID();
  const todaySessionId = randomUUID();
  const uniq = randomUUID().slice(0, 8);
  await sql(
    `insert into public.clients (id, studio_id, name, email) values ($1,$2,$3,$4)`,
    [
      clientId,
      seed.studioId,
      `Repeat Client ${seed.runId}-${uniq}`,
      `e2e-repeat-${seed.runId}-${uniq}@harness.local`,
    ],
  );
  await sql(
    `insert into public.sessions (id, studio_id, client_id, practitioner_id, modality, started_at)
     values ($1,$2,$3,$4,'electrolysis','2026-01-01T10:00:00Z')`,
    [previousSessionId, seed.studioId, clientId, prac.id],
  );

  const areas = [
    { area: "Chin", side: "left", mode: "thermo", energy: 11, freq: "13.56 MHz" },
    { area: "Upper lip", side: "bilateral", mode: "thermo", energy: 24, freq: "27.12 MHz" },
  ] as const;
  for (let i = 0; i < areas.length; i++) {
    const a = areas[i];
    const blockId = randomUUID();
    await sql(
      `insert into public.session_blocks (
         id, studio_id, session_id, sort_order, primary_area, side, mode, energy_level,
         machine_frequency, minutes_performed, tolerance_rating, reaction_type,
         reaction_notes, caution_for_next_session, caution_note)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,19,4,'mild_redness','pink afterwards',true,'go gentler')`,
      [blockId, seed.studioId, previousSessionId, i + 1, a.area, a.side, a.mode, a.energy, a.freq],
    );
    await sql(
      `insert into public.session_block_areas (id, studio_id, session_block_id, area, laterality, display_order)
       values ($1,$2,$3,$4,$5,0)`,
      [randomUUID(), seed.studioId, blockId, a.area, a.side],
    );
    await sql(
      `insert into public.electrolysis_entries (
         id, session_id, block_id, area, areas, mode, energy_level, machine_frequency,
         thermolysis_intensity_percent, thermolysis_duration_seconds, pulse_count,
         minutes_performed, hairs_treated, comments, observation_chips)
       values ($1,$2,$3,$4,array[$4]::text[],$5,$6,$7,44,3,1,19,71,
               'last visit narrative', '["Coarse hair"]'::jsonb)`,
      [randomUUID(), previousSessionId, blockId, a.area, a.mode, a.energy, a.freq],
    );
  }

  await sql(
    `insert into public.sessions (id, studio_id, client_id, practitioner_id, modality, started_at)
     values ($1,$2,$3,$4,'electrolysis','2026-06-01T10:00:00Z')`,
    [todaySessionId, seed.studioId, clientId, prac.id],
  );
  return { clientId, todaySessionId, previousSessionId };
}

// Every live block of a session with its setup AND its today's-facts columns,
// ordered by sort_order — the ground truth the fast-charting journey asserts.
export async function getSessionBlocksWithFacts(sessionId: string): Promise<
  Array<{
    id: string;
    sort_order: number;
    primary_area: string | null;
    side: string | null;
    mode: string | null;
    energy_level: string | number | null;
    machine_frequency: string | null;
    minutes_performed: number | null;
    tolerance_rating: number | null;
    reaction_type: string | null;
    reaction_notes: string | null;
    caution_for_next_session: boolean | null;
    caution_note: string | null;
    hairs_treated: number | null;
    comments: string | null;
    observation_chips: unknown;
    thermolysis_intensity_percent: number | null;
  }>
> {
  return sql(
    `select b.id, b.sort_order, b.primary_area, b.side, b.mode, b.energy_level,
            b.machine_frequency, b.minutes_performed, b.tolerance_rating, b.reaction_type,
            b.reaction_notes, b.caution_for_next_session, b.caution_note,
            e.hairs_treated, e.comments, e.observation_chips, e.thermolysis_intensity_percent
       from public.session_blocks b
       left join lateral (
         select * from public.electrolysis_entries e2
          where e2.block_id = b.id and e2.deleted_at is null
          order by e2.created_at asc, e2.id asc limit 1
       ) e on true
      where b.session_id = $1 and b.deleted_at is null
      order by b.sort_order asc`,
    [sessionId],
  );
}

// The 0157 provenance ledger rows for a target session — the at-most-once proof
// that a double submit produced ONE committed copy, not two.
export async function getCopyOperationCount(sessionId: string): Promise<number> {
  const rows = await sql<{ n: string }>(
    `select count(*)::int as n from public.session_copy_operations where target_session_id = $1`,
    [sessionId],
  );
  return Number(rows[0]?.n ?? 0);
}

// A stable digest of a session's clinical content, used to prove the HISTORICAL
// visit is byte-identical before and after today's charting.
export async function getSessionContentDigest(sessionId: string): Promise<string> {
  const rows = await sql<{ digest: string }>(
    `select coalesce(md5(string_agg(row_line, '|' order by row_line)), 'empty') as digest
       from (
         select b.id::text || ':' || coalesce(b.primary_area,'') || ':' || coalesce(b.side,'')
                || ':' || coalesce(b.mode,'') || ':' || coalesce(b.energy_level::text,'')
                || ':' || coalesce(b.minutes_performed::text,'') || ':' || coalesce(b.tolerance_rating::text,'')
                || ':' || coalesce(b.reaction_type,'') || ':' || coalesce(b.reaction_notes,'')
                || ':' || coalesce(b.caution_note,'') || ':' || coalesce(b.updated_at::text,'')
                || ':' || coalesce(e.hairs_treated::text,'') || ':' || coalesce(e.comments,'')
                || ':' || coalesce(e.observation_chips::text,'')
                || ':' || coalesce(e.minutes_performed::text,'') as row_line
           from public.session_blocks b
           left join public.electrolysis_entries e on e.block_id = b.id and e.deleted_at is null
          where b.session_id = $1 and b.deleted_at is null
       ) t`,
    [sessionId],
  );
  return rows[0]?.digest ?? "empty";
}

// Mutate the source session so its fingerprint changes (stale-preview test).
export async function bumpSourceBlockEnergy(sessionId: string): Promise<void> {
  const [actor] = await sql<{ user_id: string }>(
    `select p.user_id from public.sessions s
       join public.practitioners p on p.id = s.practitioner_id and p.studio_id = s.studio_id and p.active
      where s.id = $1`,
    [sessionId],
  );
  if (!actor?.user_id) throw new Error("bumpSourceBlockEnergy: no active session practitioner");
  await sql(
    `update public.session_blocks set energy_level = coalesce(energy_level,0) + 1
      where session_id = $1 and deleted_at is null`,
    [sessionId],
    actor.user_id,
  );
}

// Seed N services all sharing the LEGACY sort_order = 100 — the real production
// shape (0021 defaults to 100 and the "next" allocator is scoped per modality,
// so a studio with more than one modality is guaranteed to have ties). Returns
// name -> id. Used by the service-order e2e to reproduce Chloe's defect.
export async function seedE2eTiedServices(
  studioId: string,
  names: ReadonlyArray<string>,
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const name of names) {
    const rows = await sql<{ id: string }>(
      `insert into public.services
         (studio_id, name, default_duration_minutes, price_cents, active, modality, sort_order)
       values ($1,$2,30,9500,true,'electrolysis',100) returning id`,
      [studioId, name],
    );
    out[name] = rows[0]!.id;
  }
  return out;
}

// The order the PUBLIC BOOKING page's own query returns — its exact filter and
// ORDER BY (app/book/[slug]/page.tsx). Used to prove settings and public booking
// resolve to the identical order without depending on the separate
// practitioner-eligibility filtering the booking FORM applies afterwards.
export async function getPublicBookingServiceOrder(studioId: string): Promise<string[]> {
  const rows = await sql<{ name: string }>(
    `select name from public.services
      where studio_id = $1 and active = true
      order by sort_order asc, name asc, id asc`,
    [studioId],
  );
  return rows.map((r) => r.name);
}

// The studio's VISIBLE service order as the database holds it, in the canonical
// (sort_order, name, id) order every surface must agree on.
export async function getStudioServiceOrder(
  studioId: string,
): Promise<Array<{ name: string; sort_order: number; calendar_color: string | null }>> {
  const rows = await sql<{ name: string; sort_order: number; calendar_color: string | null }>(
    `select name, sort_order, calendar_color
       from public.services
      where studio_id = $1 and active
      order by sort_order asc, name asc, id asc`,
    [studioId],
  );
  return rows.map((r) => ({ ...r, sort_order: Number(r.sort_order) }));
}

// Seed a client with (a) a completed prior session carrying a full treatment
// setup and an optional caution note — the two things the dashboard's "Before
// today" preview renders — and (b) a confirmed appointment TODAY in the studio's
// local timezone so the client appears on the Today roster.
//
// The caution note becomes the "Remember:" line; the block's machine settings
// become the "Latest setup:" line. Used by the dashboard-memory e2e to prove the
// full text is rendered at iPhone width.
export async function seedE2eDashboardMemoryClient(
  seed: E2eSeed,
  // `nextVisitNote` is the PLAN note (sessions.next_session_note) — a distinct
  // fact from the caution. The combined Today card labels them separately, so
  // tests need to set them independently.
  opts: { cautionNote: string | null; nextVisitNote?: string | null },
): Promise<{ clientId: string; appointmentId: string }> {
  const prac = (
    await sql<{ id: string }>(
      `select id from public.practitioners where studio_id = $1 and role = 'owner' limit 1`,
      [seed.studioId],
    )
  )[0];
  const clientId = randomUUID();
  const priorSessionId = randomUUID();
  const blockId = randomUUID();
  const uniq = randomUUID().slice(0, 8);
  await sql(
    `insert into public.clients (id, studio_id, name, email) values ($1,$2,$3,$4)`,
    [
      clientId,
      seed.studioId,
      `Memory Client ${seed.runId}-${uniq}`,
      `e2e-memory-${seed.runId}-${uniq}@harness.local`,
    ],
  );
  // A COMPLETED prior session (started in the past) so it counts as history.
  await sql(
    `insert into public.sessions (id, studio_id, client_id, practitioner_id, modality, started_at, next_session_note)
     values ($1,$2,$3,$4,'electrolysis', now() - interval '30 days', $5)`,
    [priorSessionId, seed.studioId, clientId, prac.id, opts.nextVisitNote ?? null],
  );
  await sql(
    `insert into public.session_blocks
       (id, studio_id, session_id, sort_order, primary_area, side, mode, apilus_modality,
        energy_level, minutes_performed, machine_frequency, probe_label,
        caution_for_next_session, caution_note)
     values ($1,$2,$3,1,'Upper lip','left','thermolysis','Synchro',
        8, 20, '27.12 MHz', 'Ballet · Gold · Two-piece · F3 Short', $4, $5)`,
    [blockId, seed.studioId, priorSessionId, opts.cautionNote != null, opts.cautionNote],
  );
  await sql(
    `insert into public.session_block_areas (id, studio_id, session_block_id, area, laterality, display_order)
     values ($1,$2,$3,'Upper lip','left',0)`,
    [randomUUID(), seed.studioId, blockId],
  );
  await sql(
    `insert into public.electrolysis_entries
       (id, session_id, block_id, area, areas, mode, energy_level, minutes_performed,
        machine_frequency, hairs_treated)
     values ($1,$2,$3,'Upper lip',array['Upper lip']::text[],'thermo',8,20,'27.12 MHz',40)`,
    [randomUUID(), priorSessionId, blockId],
  );
  // An appointment TODAY in the studio's local day (seedE2eStudio pins a
  // fixed-offset zone whose local clock reads ~09:00, so "now + 2h" is today).
  const starts = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
  const ends = new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString();
  const appointmentId = await seedConfirmedAppointment(
    seed.studioId,
    prac.id,
    clientId,
    starts,
    ends,
  );
  return { clientId, appointmentId };
}

// A SECOND appointment today for an EXISTING client — the case that proves the
// combined view joins by appointment id, not client id. Two appointments for
// one person must stay two cards.
export async function seedE2eSecondAppointmentToday(
  seed: E2eSeed,
  clientId: string,
  hoursFromNow: number,
): Promise<{ appointmentId: string }> {
  const prac = (
    await sql<{ id: string }>(
      `select id from public.practitioners where studio_id = $1 and role = 'owner' limit 1`,
      [seed.studioId],
    )
  )[0];
  const starts = new Date(Date.now() + hoursFromNow * 3600 * 1000).toISOString();
  const ends = new Date(Date.now() + (hoursFromNow + 1) * 3600 * 1000).toISOString();
  const appointmentId = await seedConfirmedAppointment(
    seed.studioId,
    prac.id,
    clientId,
    starts,
    ends,
  );
  return { appointmentId };
}

// A session LINKED to an appointment that has already ENDED — the state the
// Finish appointment workflow exists for. `postcare` seeds the send-state
// columns so the sent / failed / sending branches can be exercised without ever
// touching a provider.
export async function seedE2eEndedAppointmentSession(
  seed: E2eSeed,
  opts: {
    status?: "confirmed" | "completed" | "cancelled" | "no_show";
    endedHoursAgo?: number;
    // Ends shortly in the FUTURE, so a test can watch the completion control's
    // own timer cross ends_at without reloading.
    endsInSeconds?: number;
    // STARTS shortly in the future (B6 / 0175): completion is gated on
    // starts_at, not ends_at, so watching the control self-enable means
    // watching its timer cross the START. Takes precedence over the two
    // ends-relative options.
    startsInSeconds?: number;
    clientEmail?: string | null;
    charted?: boolean;
    aftercareExplained?: boolean;
    postcare?: {
      sentAt?: string | null;
      failedAt?: string | null;
      claimedAt?: string | null;
      attempts?: number;
    };
    serviceModality?: string | null;
  } = {},
): Promise<{ clientId: string; sessionId: string; appointmentId: string }> {
  const prac = (
    await sql<{ id: string }>(
      `select id from public.practitioners where studio_id = $1 and role = 'owner' limit 1`,
      [seed.studioId],
    )
  )[0];
  const clientId = randomUUID();
  const sessionId = randomUUID();
  const uniq = randomUUID().slice(0, 8);
  const email =
    opts.clientEmail === undefined
      ? `e2e-finish-${seed.runId}-${uniq}@harness.local`
      : opts.clientEmail;
  await sql(
    `insert into public.clients (id, studio_id, name, email) values ($1,$2,$3,$4)`,
    [clientId, seed.studioId, `Finish Client ${seed.runId}-${uniq}`, email],
  );
  const hoursAgo = opts.endedHoursAgo ?? 2;
  const starts =
    opts.startsInSeconds != null
      ? new Date(Date.now() + opts.startsInSeconds * 1000).toISOString()
      : opts.endsInSeconds != null
        ? new Date(Date.now() - 30 * 60 * 1000).toISOString()
        : new Date(Date.now() - (hoursAgo + 1) * 3600 * 1000).toISOString();
  const ends =
    opts.startsInSeconds != null
      ? new Date(Date.now() + (opts.startsInSeconds + 60 * 60) * 1000).toISOString()
      : opts.endsInSeconds != null
        ? new Date(Date.now() + opts.endsInSeconds * 1000).toISOString()
        : new Date(Date.now() - hoursAgo * 3600 * 1000).toISOString();
  const appointmentId = await seedConfirmedAppointment(
    seed.studioId,
    prac.id,
    clientId,
    starts,
    ends,
  );
  if (opts.status && opts.status !== "confirmed") {
    await sql(`update public.appointments set status = $2 where id = $1`, [
      appointmentId,
      opts.status,
    ]);
  }
  const pc = opts.postcare ?? {};
  await sql(
    `update public.appointments
        set postcare_email_sent_at = $2,
            postcare_email_failed_at = $3,
            postcare_email_claimed_at = $4,
            postcare_email_send_attempts = $5
      where id = $1`,
    [
      appointmentId,
      pc.sentAt ?? null,
      pc.failedAt ?? null,
      pc.claimedAt ?? null,
      pc.attempts ?? 0,
    ],
  );
  await sql(
    `insert into public.sessions (id, studio_id, client_id, practitioner_id, modality, appointment_id, started_at, aftercare_and_risks_explained_at)
     values ($1,$2,$3,$4,'electrolysis',$5, now() - interval '2 hours', $6)`,
    [
      sessionId,
      seed.studioId,
      clientId,
      prac.id,
      appointmentId,
      opts.aftercareExplained ? new Date().toISOString() : null,
    ],
  );
  if (opts.charted) {
    const blockId = randomUUID();
    await sql(
      `insert into public.session_blocks
         (id, studio_id, session_id, sort_order, primary_area, mode, energy_level, minutes_performed, machine_frequency)
       values ($1,$2,$3,1,'Chin','thermo',5,10,'13.56 MHz')`,
      [blockId, seed.studioId, sessionId],
    );
  }
  return { clientId, sessionId, appointmentId };
}

// A LASER session with one entry, live or soft-deleted. Proves the charting
// state is computed from the session's OWN modality rows.
export async function seedE2eLaserSessionWithEntry(
  seed: E2eSeed,
  opts: { deleted: boolean },
): Promise<{ clientId: string; sessionId: string }> {
  const prac = (
    await sql<{ id: string }>(
      `select id from public.practitioners where studio_id = $1 and role = 'owner' limit 1`,
      [seed.studioId],
    )
  )[0];
  const clientId = randomUUID();
  const sessionId = randomUUID();
  const uniq = randomUUID().slice(0, 8);
  await sql(
    `insert into public.clients (id, studio_id, name, email) values ($1,$2,$3,$4)`,
    [clientId, seed.studioId, `Laser Client ${seed.runId}-${uniq}`, `e2e-laser-${seed.runId}-${uniq}@harness.local`],
  );
  await sql(
    `insert into public.sessions (id, studio_id, client_id, practitioner_id, modality, started_at)
     values ($1,$2,$3,$4,'laser', now() - interval '1 hour')`,
    [sessionId, seed.studioId, clientId, prac.id],
  );
  await sql(
    `insert into public.laser_entries (id, session_id, zone, deleted_at)
     values ($1,$2,'Chin',$3)`,
    [randomUUID(), sessionId, opts.deleted ? new Date().toISOString() : null],
  );
  return { clientId, sessionId };
}

// A session whose sessions.appointment_id points at an appointment belonging to
// a DIFFERENT client — the lineage the Finish query must reject.
export async function seedE2eCrossClientLinkedSession(
  seed: E2eSeed,
): Promise<{ clientId: string; sessionId: string; appointmentId: string }> {
  const prac = (
    await sql<{ id: string }>(
      `select id from public.practitioners where studio_id = $1 and role = 'owner' limit 1`,
      [seed.studioId],
    )
  )[0];
  const otherClientId = randomUUID();
  const clientId = randomUUID();
  const sessionId = randomUUID();
  const uniq = randomUUID().slice(0, 8);
  for (const [cid, tag] of [
    [otherClientId, "other"],
    [clientId, "owner"],
  ] as const) {
    await sql(
      `insert into public.clients (id, studio_id, name, email) values ($1,$2,$3,$4)`,
      [cid, seed.studioId, `X ${tag} ${seed.runId}-${uniq}`, `e2e-x-${tag}-${seed.runId}-${uniq}@harness.local`],
    );
  }
  const starts = new Date(Date.now() - 3 * 3600 * 1000).toISOString();
  const ends = new Date(Date.now() - 2 * 3600 * 1000).toISOString();
  // The appointment belongs to the OTHER client.
  const appointmentId = await seedConfirmedAppointment(
    seed.studioId,
    prac.id,
    otherClientId,
    starts,
    ends,
  );
  await sql(
    `insert into public.sessions (id, studio_id, client_id, practitioner_id, modality, appointment_id, started_at)
     values ($1,$2,$3,$4,'electrolysis',$5, now() - interval '2 hours')`,
    [sessionId, seed.studioId, clientId, prac.id, appointmentId],
  );
  return { clientId, sessionId, appointmentId };
}

// A freeform session with NO linked appointment.
/**
 * Stamp SENTINEL values into fields that live ONLY in the full treatment card.
 *
 * These are the fields the compact row never paints: probe lot, reaction note,
 * numbing note, per-pass comments. Seeding unique strings into them lets a
 * browser test assert the exact security property — that none of it reaches the
 * page before the practitioner opens the disclosure — rather than asserting a
 * proxy for it.
 */
export async function seedE2eFullDetailSentinels(
  studioId: string,
  clientId: string,
  sentinels: {
    probeLot: string;
    reactionNote: string;
    numbingNote: string;
    entryComment: string;
  },
): Promise<void> {
  const block = (
    await sql<{ id: string; session_id: string; user_id: string }>(
      `select b.id, b.session_id, p.user_id
         from public.session_blocks b
         join public.sessions s on s.id = b.session_id
         join public.practitioners p on p.id = s.practitioner_id and p.studio_id = s.studio_id and p.active
        where s.studio_id = $1 and s.client_id = $2
        order by s.started_at desc
        limit 1`,
      [studioId, clientId],
    )
  )[0];
  if (!block?.user_id) throw new Error("seedE2eFullDetailSentinels: no seeded block found");
  await sql(
    `update public.session_blocks
        set probe_lot_number = $2,
            reaction_notes = $3,
            numbing_notes = $4
      where id = $1`,
    [block.id, sentinels.probeLot, sentinels.reactionNote, sentinels.numbingNote],
    block.user_id,
  );
  await sql(
    `update public.electrolysis_entries
        set comments = $2
      where block_id = $1`,
    [block.id, sentinels.entryComment],
    block.user_id,
  );
}

export async function seedE2eUnlinkedSession(
  seed: E2eSeed,
): Promise<{ clientId: string; sessionId: string }> {
  return seedE2eDraftElectrolysisSession(seed);
}

// Configure (or clear) the studio's postcare aftercare text.
export async function setStudioPostcareText(
  studioId: string,
  text: string | null,
): Promise<void> {
  await sql(`update public.studios set postcare_aftercare_text = $2 where id = $1`, [
    studioId,
    text,
  ]);
}

export async function getAppointmentPostcareState(appointmentId: string): Promise<{
  status: string;
  sentAt: string | null;
  attempts: number;
}> {
  const rows = await sql<{
    status: string;
    postcare_email_sent_at: string | null;
    postcare_email_send_attempts: number;
  }>(
    `select status, postcare_email_sent_at, postcare_email_send_attempts
       from public.appointments where id = $1`,
    [appointmentId],
  );
  return {
    status: rows[0].status,
    sentAt: rows[0].postcare_email_sent_at,
    attempts: rows[0].postcare_email_send_attempts,
  };
}

export async function getSessionAftercareStamp(
  sessionId: string,
): Promise<string | null> {
  const rows = await sql<{ aftercare_and_risks_explained_at: string | null }>(
    `select aftercare_and_risks_explained_at from public.sessions where id = $1`,
    [sessionId],
  );
  return rows[0]?.aftercare_and_risks_explained_at ?? null;
}

export async function getSessionBlockAreas(sessionId: string): Promise<string[]> {
  const rows = await sql<{ area: string; laterality: string }>(
    `select a.area, a.laterality
       from public.session_block_areas a
       join public.session_blocks b on b.id = a.session_block_id
      where b.session_id = $1 and b.deleted_at is null
      order by a.session_block_id, a.display_order, a.created_at`,
    [sessionId],
  );
  return rows.map((r) => `${r.area}|${r.laterality}`);
}

// The LEGACY projection persisted alongside the structured rows
// (session_blocks.primary_area = the first area). The custom-area keystroke
// defect showed up here as a one-letter fragment, so the hotfix e2e asserts it
// directly.
export async function getSessionBlockPrimaryAreas(sessionId: string): Promise<Array<string | null>> {
  const rows = await sql<{ primary_area: string | null }>(
    `select primary_area
       from public.session_blocks
      where session_id = $1 and deleted_at is null
      order by created_at`,
    [sessionId],
  );
  return rows.map((r) => r.primary_area);
}

// Seed a bare client under the studio (no session). Used by the clinical-notes
// e2e to exercise the consultation/skin-hair surfaces on the client profile.
export async function seedE2eClient(seed: E2eSeed): Promise<{ clientId: string }> {
  const clientId = randomUUID();
  const uniq = randomUUID().slice(0, 8);
  await sql(
    `insert into public.clients (id, studio_id, name, email) values ($1,$2,$3,$4)`,
    [
      clientId,
      seed.studioId,
      `Notes Client ${seed.runId}-${uniq}`,
      `e2e-notes-${seed.runId}-${uniq}@harness.local`,
    ],
  );
  return { clientId };
}

// Seed one mutable pinned note (client_pinned_notes) for the client, attributed
// to the owner practitioner. Returns its id so the e2e can assert it is edited
// in place (same id).
export async function seedPinnedNote(
  studioId: string,
  clientId: string,
  text: string,
): Promise<string> {
  const rows = await sql<{ id: string }>(
    `insert into public.client_pinned_notes (id, client_id, studio_id, text, created_by_practitioner_id)
     values (gen_random_uuid(), $1, $2, $3,
             (select id from public.practitioners where studio_id=$2 and role='owner' limit 1))
     returning id`,
    [clientId, studioId, text],
  );
  return rows[0]!.id;
}

export async function getPinnedNoteById(
  noteId: string,
): Promise<{ id: string; text: string } | null> {
  const rows = await sql<{ id: string; text: string }>(
    `select id, text from public.client_pinned_notes where id=$1`,
    [noteId],
  );
  return rows[0] ?? null;
}

// Ground truth for the clinical-notes e2e: how many rows of a kind exist, and
// the CURRENT (non-superseded) body for a kind.
export async function getClinicalNoteCount(
  clientId: string,
  kind?: string,
): Promise<number> {
  const rows = await sql<{ n: string }>(
    `select count(*)::int as n from public.client_clinical_notes
      where client_id = $1 and ($2::text is null or kind = $2)`,
    [clientId, kind ?? null],
  );
  return Number(rows[0]?.n ?? 0);
}

export async function getLatestClinicalNoteBody(
  clientId: string,
  kind: string,
): Promise<string | null> {
  const rows = await sql<{ body: string }>(
    `select body from public.client_clinical_notes n
      where n.client_id = $1 and n.kind = $2
        and not exists (
          select 1 from public.client_clinical_notes r
          where r.supersedes_note_id = n.id
        )
      order by n.occurred_at desc, n.created_at desc
      limit 1`,
    [clientId, kind],
  );
  return rows[0]?.body ?? null;
}

// Ground-truth checks the amend spec asserts against the real DB.
export async function getAmendmentCount(sessionId: string): Promise<number> {
  const rows = await sql<{ n: string }>(
    `select count(*)::text as n from public.clinical_record_amendments where session_id = $1`,
    [sessionId],
  );
  return Number(rows[0]?.n ?? "0");
}

export async function getClinicalAuditEventCount(
  sessionId: string,
  operationType: string,
): Promise<number> {
  const rows = await sql<{ n: string }>(
    `select count(*)::text as n from public.clinical_audit_events
      where session_id = $1 and operation_type = $2`,
    [sessionId, operationType],
  );
  return Number(rows[0]?.n ?? "0");
}

export async function getSessionRecordState(
  sessionId: string,
): Promise<{ record_version: number; current_snapshot_id: string | null }> {
  const rows = await sql<{ record_version: number; current_snapshot_id: string | null }>(
    `select record_version, current_snapshot_id from public.sessions where id = $1`,
    [sessionId],
  );
  return rows[0];
}

// Read-only lookups the spec uses to bridge between UI steps.

// Intake links are SIGNED tokens (lib/intake/tokens.ts), not stored
// columns. Recreate the exact format here with the E2E dummy
// INTAKE_SIGNING_SECRET so the spec can follow the same link the
// confirmation email would have carried (the email itself fails
// gracefully against the dummy Resend key).
const E2E_INTAKE_SIGNING_SECRET = "dummy-intake-signing-secret";

function base64Url(buf: Buffer): string {
  return buf
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

// Mint the signed link for a KNOWN intake row. Extracted from
// getIntakeTokenForClient so a spec that seeded its own intake can follow the
// same link without a round trip through the client's email — there is exactly
// one token format in this harness, and it lives here.
export function mintIntakeToken(intakeId: string): string {
  const expiresAt = new Date(Date.now() + 13 * 24 * 60 * 60 * 1000);
  const payload = base64Url(
    Buffer.from(
      JSON.stringify({ intake_id: intakeId, expires_at: expiresAt.toISOString() }),
    ),
  );
  const signature = base64Url(
    createHmac("sha256", E2E_INTAKE_SIGNING_SECRET).update(payload).digest(),
  );
  return `${payload}.${signature}`;
}

export async function getIntakeTokenForClient(
  studioId: string,
  clientEmail: string,
): Promise<string | null> {
  const rows = await sql<{ id: string }>(
    `select f.id
       from public.client_intake_forms f
       join public.clients c on c.id = f.client_id
      where f.studio_id = $1 and lower(c.email) = lower($2)
      order by f.created_at desc limit 1`,
    [studioId, clientEmail],
  );
  const intakeId = rows[0]?.id;
  if (!intakeId) return null;
  return mintIntakeToken(intakeId);
}

// Park a seeded draft on a specific wizard step. The public page reads
// `current_step` straight into IntakeWizard's initialStep, so this is what lets
// a spec open directly on the Acknowledgments step instead of driving four
// pages of unrelated questions to reach it.
export async function setIntakeCurrentStep(
  intakeId: string,
  step: number,
): Promise<void> {
  await sql(`update public.client_intake_forms set current_step = $2 where id = $1`, [
    intakeId,
    step,
  ]);
}

export async function getClientIdByEmail(
  studioId: string,
  clientEmail: string,
): Promise<string | null> {
  const rows = await sql<{ id: string }>(
    `select id from public.clients where studio_id = $1 and lower(email) = lower($2) limit 1`,
    [studioId, clientEmail],
  );
  return rows[0]?.id ?? null;
}

export async function getAppointmentsForClient(
  studioId: string,
  clientId: string,
): Promise<Array<{ id: string; starts_at: string; status: string }>> {
  return sql(
    `select id, starts_at, status from public.appointments
      where studio_id = $1 and client_id = $2 order by starts_at`,
    [studioId, clientId],
  );
}

// PR #260: appointment tokens are hashed at rest, so the raw token a
// confirmation email carried can no longer be read back from the DB. The
// public /cancel, /reschedule, and /manage routes all accept the stateless
// HMAC fallback (the same token the portal + reminders mint), so this
// helper mints one — matching lib/booking/tokens.ts byte-for-byte using
// the dummy e2e signing secret the dev server runs with — so the e2e can
// drive a working manage/cancel/reschedule link end to end.
function base64url(buf: Buffer): string {
  return buf
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

export async function getCancellationToken(
  studioId: string,
  appointmentId: string,
): Promise<string | null> {
  const rows = await sql<{ starts_at: string | null }>(
    `select starts_at from public.appointments
      where studio_id = $1 and id = $2`,
    [studioId, appointmentId],
  );
  const startsAt = rows[0]?.starts_at;
  if (!startsAt) return null;
  const payloadB64 = base64url(
    Buffer.from(
      JSON.stringify({
        appointment_id: appointmentId,
        expires_at: new Date(startsAt).toISOString(),
      }),
    ),
  );
  const sig = base64url(
    createHmac("sha256", E2E_WEB_SERVER_ENV.APPOINTMENT_SIGNING_SECRET)
      .update(payloadB64)
      .digest(),
  );
  return `${payloadB64}.${sig}`;
}

// Read a service's persisted calendar_color (0153) — used by the color e2e.
export async function getServiceCalendarColor(serviceId: string): Promise<string | null> {
  const rows = await sql<{ calendar_color: string | null }>(
    `select calendar_color from public.services where id=$1`,
    [serviceId],
  );
  return rows[0]?.calendar_color ?? null;
}

// Count treatment plans for a client — proves the create-from-appointment flow
// creates ZERO rows on open/cancel and exactly one on Save.
export async function getTreatmentPlanCount(clientId: string): Promise<number> {
  const rows = await sql<{ n: string }>(
    `select count(*)::int n from public.treatment_plans where client_id=$1`,
    [clientId],
  );
  return Number(rows[0]?.n ?? 0);
}

// Seed / read a client's personal_notes (plain text) for the bullets e2e.
// personal_notes lives on client_personal_notes (migration 0035, unique client_id);
// the BEFORE trigger keeps studio_id synced to the parent client.
// Chloe Session 1A: seed the RETIRED legacy `clients.skin_notes` column so a
// browser test can prove historical text is still displayed read-only under the
// "Legacy skin notes" heading. This writes the column directly on purpose — the
// application no longer has any writer for it, which is the point.
export async function seedLegacyClientSkinNotes(
  clientId: string,
  text: string,
): Promise<void> {
  await sql(`update public.clients set skin_notes = $2 where id = $1`, [
    clientId,
    text,
  ]);
}

export async function seedClientPersonalNotes(clientId: string, text: string): Promise<void> {
  await sql(
    `insert into public.client_personal_notes (client_id, studio_id, personal_notes)
     values ($1, (select studio_id from public.clients where id = $1), $2)
     on conflict (client_id) do update set personal_notes = excluded.personal_notes`,
    [clientId, text],
  );
}
export async function getClientPersonalNotes(clientId: string): Promise<string> {
  const rows = await sql<{ personal_notes: string | null }>(
    `select personal_notes from public.client_personal_notes where client_id = $1`,
    [clientId],
  );
  return rows[0]?.personal_notes ?? "";
}

// ---------------------------------------------------------------------------
// Intake review integrity (F-CLIN-004) helpers.
//
// Seed intake rows in a chosen lifecycle state and read them straight back
// from the database, so the browser E2E can use DB STATE as the oracle rather
// than trusting on-screen copy. Rows are INSERTed (migration 0118's guard is a
// BEFORE UPDATE trigger and does not fire on insert), so a submitted or
// reviewed fixture can be created directly.
// ---------------------------------------------------------------------------

export type E2eIntakeState = "in_progress" | "submitted" | "reviewed";

export async function seedE2eIntake(
  studioId: string,
  clientId: string,
  state: E2eIntakeState,
  responses: Record<string, unknown> = { has_allergies: "no" },
): Promise<string> {
  const id = randomUUID();
  if (state === "in_progress") {
    await sql(
      `insert into public.client_intake_forms
         (id, studio_id, client_id, status, responses)
       values ($1, $2, $3, 'in_progress', $4::jsonb)`,
      [id, studioId, clientId, JSON.stringify(responses)],
    );
  } else if (state === "submitted") {
    await sql(
      `insert into public.client_intake_forms
         (id, studio_id, client_id, status, responses, submitted_at)
       values ($1, $2, $3, 'submitted', $4::jsonb, now())`,
      [id, studioId, clientId, JSON.stringify(responses)],
    );
  } else {
    await sql(
      `insert into public.client_intake_forms
         (id, studio_id, client_id, status, responses, submitted_at, reviewed_at, reviewed_by)
       values ($1, $2, $3, 'reviewed', $4::jsonb, now(), now(),
               (select id from public.practitioners where studio_id=$2 and role='owner' limit 1))`,
      [id, studioId, clientId, JSON.stringify(responses)],
    );
  }
  return id;
}

export type E2eIntakeRow = {
  id: string;
  client_id: string;
  status: E2eIntakeState;
  submitted_at: string | null;
  reviewed_at: string | null;
  reviewed_by: string | null;
  practitioner_notes: string | null;
  // The stored answers. Included so a spec can assert what was actually
  // persisted — e.g. that the versioned acknowledgement record carries the
  // server's own wording and timestamp rather than whatever the browser sent.
  responses: Record<string, unknown>;
};

// The oracle. Reads the durable row, not the screen.
export async function getIntakeRow(intakeId: string): Promise<E2eIntakeRow | null> {
  const rows = await sql<E2eIntakeRow>(
    `select id, client_id, status,
            submitted_at::text as submitted_at,
            reviewed_at::text  as reviewed_at,
            reviewed_by,
            practitioner_notes,
            coalesce(responses, '{}'::jsonb) as responses
       from public.client_intake_forms
      where id = $1`,
    [intakeId],
  );
  return rows[0] ?? null;
}

// Counts how many intakes for this studio are currently reviewed — used to
// prove that a double confirm produced exactly ONE transition, not two.
export async function countReviewedIntakes(studioId: string): Promise<number> {
  const rows = await sql<{ n: string }>(
    `select count(*)::int n from public.client_intake_forms
      where studio_id = $1 and status = 'reviewed' and deleted_at is null`,
    [studioId],
  );
  return Number(rows[0]?.n ?? 0);
}

// Transition an intake to reviewed OUT OF BAND. Models "another device reviewed
// this row while your tab was open" for the stale-page E2E.
//
// MIGRATION 0162 CHANGED HOW THIS MUST BE DONE. It previously ran as plain
// service-role SQL, which migration 0118 exempted because auth.uid() is null.
// 0162 deliberately removes that exemption for the incoming review transition —
// no runtime service-role path marks an intake reviewed, so a service-role
// review now FAILS CLOSED. Doing it that way would raise 23514 and break this
// helper.
//
// So the helper now performs a LEGITIMATE authenticated review: it adopts the
// reviewing practitioner's own auth user for one transaction (exactly as
// PostgREST presents a logged-in member to Postgres) and issues the same
// statement the application would. That is also a more faithful model of
// "another device" than a service-role write ever was.
export async function markReviewedOutOfBand(
  intakeId: string,
  practitionerId: string,
): Promise<void> {
  const client = new PgClient({ connectionString: E2E_DB_URL });
  await client.connect();
  try {
    const owner = await client.query<{ user_id: string }>(
      `select user_id from public.practitioners where id = $1`,
      [practitionerId],
    );
    const userId = owner.rows[0]?.user_id;
    if (!userId) {
      throw new Error(
        `markReviewedOutOfBand: practitioner ${practitionerId} has no auth user`,
      );
    }
    await client.query("begin");
    await client.query("set local role authenticated");
    await client.query("select set_config('request.jwt.claims', $1, true)", [
      JSON.stringify({ sub: userId, role: "authenticated" }),
    ]);
    const res = await client.query(
      `update public.client_intake_forms
          set status = 'reviewed', reviewed_at = now(), reviewed_by = $2
        where id = $1 and status = 'submitted'
        returning id`,
      [intakeId, practitionerId],
    );
    if (res.rowCount !== 1) {
      throw new Error(
        `markReviewedOutOfBand: expected exactly 1 transitioned row, got ${res.rowCount}`,
      );
    }
    await client.query("commit");
  } catch (e) {
    await client.query("rollback").catch(() => undefined);
    throw e;
  } finally {
    await client.end();
  }
}

// ---------------------------------------------------------------------------
// MULTI-STUDIO MEMBERSHIP (0181 regression).
//
// The production P1 that 0181 fixes only exists for a human who is an ACTIVE
// practitioner in TWO studios: the page rendered against the SELECTED studio
// while start_session resolved a DIFFERENT one with an unordered `limit 1`.
// The single-studio fixture every other spec uses is structurally incapable of
// reproducing it, which is exactly why the incident reached production.
//
// This attaches a SECOND studio to the SAME auth user as `seed`, with its own
// client, so a spec can drive the real chooser and then chart in either studio.
// ---------------------------------------------------------------------------
export type SecondStudio = {
  studioId: string;
  studioName: string;
  slug: string;
  practitionerId: string;
  clientId: string;
  clientName: string;
};

export async function seedSecondStudioForSameUser(
  seed: E2eSeed,
): Promise<SecondStudio> {
  const uniq = randomUUID().slice(0, 8);
  const studioId = randomUUID();
  const clientId = randomUUID();
  const studioName = `E2E Studio B ${uniq}`;
  const slug = `e2e-studio-b-${uniq}`;
  const clientName = `E2E Client B ${uniq}`;

  const owner = await sql<{ user_id: string; email: string }>(
    `select pr.user_id, pr.email from public.practitioners pr
      where pr.studio_id = $1 and pr.role = 'owner' limit 1`,
    [seed.studioId],
  );
  const userId = owner[0]?.user_id;
  if (!userId) throw new Error("seed failed: no owner user for the first studio");

  await sql(
    `insert into public.studios
       (id, name, owner_email, slug, timezone, buffer_minutes,
        default_appointment_duration_minutes)
     values ($1, $2, $3, $4, $5, 0, 30)`,
    [studioId, studioName, owner[0].email, slug, timezoneWithLocalMorning()],
  );

  // The SAME human, active in the second studio. This is the trigger.
  const pr = await sql<{ id: string }>(
    `insert into public.practitioners
       (studio_id, user_id, display_name, email, role, active,
        terms_accepted_at, terms_version, privacy_accepted_at, privacy_version)
     values ($1, $2, $3, $4, 'owner', true,
             now(), '2026-05-22', now(), '2026-05-22')
     returning id`,
    [studioId, userId, `E2E Owner B ${uniq}`, owner[0].email],
  );

  await sql(
    `insert into public.clients (id, studio_id, name) values ($1, $2, $3)`,
    [clientId, studioId, clientName],
  );

  return {
    studioId,
    studioName,
    slug,
    practitionerId: pr[0]!.id,
    clientId,
    clientName,
  };
}

// The practitioner row id for the FIRST studio's owner (the A-side membership),
// so a spec can assert WHICH membership was attributed rather than merely that
// a session appeared.
export async function getOwnerPractitionerIdForStudio(
  studioId: string,
): Promise<string> {
  const rows = await sql<{ id: string }>(
    `select id from public.practitioners where studio_id = $1 and role = 'owner' limit 1`,
    [studioId],
  );
  if (!rows[0]) throw new Error("no owner practitioner for studio");
  return rows[0].id;
}

// A client seeded directly into the FIRST studio, so the A-side of the
// multi-studio journey has something to chart without going through the UI.
export async function seedClientInStudio(
  studioId: string,
  label: string,
): Promise<{ clientId: string; clientName: string }> {
  const clientId = randomUUID();
  const clientName = `E2E ${label} ${randomUUID().slice(0, 8)}`;
  await sql(
    `insert into public.clients (id, studio_id, name) values ($1, $2, $3)`,
    [clientId, studioId, clientName],
  );
  return { clientId, clientName };
}

// The session rows a spec must inspect to prove tenant binding.
export async function getSessionsForClient(clientId: string): Promise<
  Array<{ id: string; studio_id: string; practitioner_id: string; modality: string }>
> {
  return sql(
    `select id, studio_id, practitioner_id, modality
       from public.sessions where client_id = $1 and deleted_at is null
      order by started_at desc`,
    [clientId],
  );
}

// ---------------------------------------------------------------------------
// Dashboard "current client + card on file" fixtures (Chloe production
// feedback). Everything here is ordinary schema seeding: no Stripe API call, no
// token, no email provider.
// ---------------------------------------------------------------------------

/**
 * A client for the Dashboard Today roster, with the email present or ABSENT.
 * A client with no email is the case where the one-click portal send must not
 * be offered as an enabled control.
 */
export async function seedE2eDashboardClient(
  seed: E2eSeed,
  opts: { label: string; withEmail?: boolean },
): Promise<{ clientId: string; name: string }> {
  const clientId = randomUUID();
  const uniq = randomUUID().slice(0, 8);
  const name = `${opts.label} ${seed.runId}-${uniq}`;
  const email =
    opts.withEmail === false
      ? null
      : `e2e-dash-${seed.runId}-${uniq}@harness.local`;
  await sql(
    `insert into public.clients (id, studio_id, name, email) values ($1,$2,$3,$4)`,
    [clientId, seed.studioId, name, email],
  );
  return { clientId, name };
}

/**
 * An appointment on TODAY'S roster with an exact interval relative to now and
 * an exact status — the only way to express "now is inside this interval" and
 * "…but the visit is already a no-show" as separate facts.
 *
 * `withService` attaches the studio's seeded CONSULTATION service, which is
 * what upgrades the row's notes action to "Start consultation notes".
 */
export async function seedE2eTodayAppointment(
  seed: E2eSeed,
  opts: {
    clientId: string;
    startsMinutesFromNow: number;
    endsMinutesFromNow: number;
    status?: "confirmed" | "completed" | "cancelled" | "no_show";
    withService?: boolean;
    /**
     * Rename the seeded consultation service. Exists for the hostile-text
     * proofs: a studio names its own services, so an unbroken 200-character
     * service name is user-controlled input reaching the Dashboard card.
     */
    serviceName?: string;
  },
): Promise<{ appointmentId: string }> {
  const practitionerId = (
    await sql<{ id: string }>(
      `select id from public.practitioners where studio_id = $1 and role = 'owner' limit 1`,
      [seed.studioId],
    )
  )[0]!.id;
  const serviceId = opts.withService
    ? (
        await sql<{ id: string }>(
          `select id from public.services where studio_id = $1 and modality = 'consultation' limit 1`,
          [seed.studioId],
        )
      )[0]?.id ?? null
    : null;
  if (serviceId && opts.serviceName) {
    await sql(`update public.services set name = $1 where id = $2`, [
      opts.serviceName,
      serviceId,
    ]);
  }
  const starts = new Date(Date.now() + opts.startsMinutesFromNow * 60_000);
  const ends = new Date(Date.now() + opts.endsMinutesFromNow * 60_000);
  const durationMinutes = Math.max(
    1,
    Math.round((ends.getTime() - starts.getTime()) / 60_000),
  );
  const rows = await sql<{ id: string }>(
    `insert into public.appointments
       (id, studio_id, client_id, practitioner_id, service_id, starts_at, ends_at,
        duration_minutes, buffer_minutes_snapshot, blocked_ends_at, status)
     values (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, 0, $6, $8)
     returning id`,
    [
      seed.studioId,
      opts.clientId,
      practitionerId,
      serviceId,
      starts.toISOString(),
      ends.toISOString(),
      durationMinutes,
      opts.status ?? "confirmed",
    ],
  );
  return { appointmentId: rows[0]!.id };
}

/**
 * An ACTIVE card on file for (studio, client) in a chosen Stripe mode, with the
 * full lineage the FKs require (studio_payment_settings -> client_stripe_
 * customers -> client_payment_methods).
 *
 * `livemode` is a parameter on purpose: seeding a LIVE card while the E2E
 * runtime is in TEST mode is the only way to prove the Dashboard refuses to
 * count an unchargeable card as "Card on file".
 *
 * No Stripe API is contacted; these are the same rows the real webhook writes.
 */
export async function seedE2eActiveCardOnFile(
  seed: E2eSeed,
  clientId: string,
  opts: { livemode?: boolean } = {},
): Promise<void> {
  const livemode = opts.livemode ?? false;
  const uniq = randomUUID().slice(0, 8);
  const accountId = `acct_e2e_${seed.runId}_${livemode ? "live" : "test"}`;
  const customerId = `cus_e2e_${uniq}`;

  await sql(
    `insert into public.studio_payment_settings
       (studio_id, stripe_account_id, stripe_account_status, stripe_charges_enabled,
        stripe_payouts_enabled, stripe_livemode)
     values ($1, $2, 'enabled', true, true, $3)
     on conflict on constraint studio_payment_settings_studio_mode_uniq
     do update set stripe_account_id = excluded.stripe_account_id`,
    [seed.studioId, accountId, livemode],
  );
  await sql(
    `insert into public.client_stripe_customers
       (client_id, studio_id, stripe_account_id, stripe_livemode, stripe_customer_id)
     values ($1, $2, $3, $4, $5)`,
    [clientId, seed.studioId, accountId, livemode, customerId],
  );
  await sql(
    `insert into public.client_payment_methods
       (studio_id, client_id, stripe_account_id, stripe_livemode, stripe_customer_id,
        stripe_payment_method_id, stripe_setup_intent_id,
        brand, last4, exp_month, exp_year, status)
     values ($1, $2, $3, $4, $5, $6, $7, 'visa', '4242', 12, 2030, 'active')`,
    [
      seed.studioId,
      clientId,
      accountId,
      livemode,
      customerId,
      `pm_e2e_${uniq}`,
      `seti_e2e_${uniq}`,
    ],
  );
}

/**
 * Give the studio the card-on-file CAPABILITY: an ACTIVE, LIVE
 * `card_authorization` consent template.
 *
 * This is the same condition the client portal uses to decide whether a client
 * has any route toward adding a card at all, and it is what the Dashboard now
 * asks BEFORE it says anything about cards. Without it a studio genuinely has
 * no card-on-file workflow, so the Dashboard renders no card pills and offers
 * no portal-link nudge — seeding a card row alone is not enough to make the
 * card UI appear, and that is the point.
 */
export async function seedE2eCardOnFileCapability(seed: E2eSeed): Promise<void> {
  await sql(
    `insert into public.consent_form_templates
       (studio_id, title, description, body, form_type, version, status, is_live)
     values ($1, 'Card authorization', 'E2E card authorization',
             'E2E card authorization body', 'card_authorization', 1, 'active', true)`,
    [seed.studioId],
  );
}

/**
 * Turn the xCell MultiPlex rollout ON for ONE studio on the OWNED LOCAL stack (the platform tables have no client grant, so this is a
 * direct database write by the harness, like every other fixture here). The app reads it per request, so no server restart is needed.
 *
 * Never a platform-wide mode change: Playwright workers share the stack, so flipping the mode to 'all' or 'off' changed what every other worker's
 * studio saw mid-test. 'pilot' with a membership row answers exactly as 'all' does for the enrolled studio and leaves every other studio off.
 */
export async function enrollStudioInChartingRollout(studioId: string): Promise<void> {
  await sql(`update public.platform_rollouts set mode = 'pilot', updated_at = now() where key = 'charting_new_view_xcell' and mode = 'off'`);
  await sql(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ('charting_new_view_xcell', $1) on conflict do nothing`, [studioId]);
}

/** Whether the xCell MultiPlex rollout answers ON for a studio, read through the app's own function. */
export async function chartingRolloutEnabledFor(studioId: string): Promise<boolean> {
  const [row] = await sql<{ on: boolean }>(`select public.platform_rollout_enabled_for('charting_new_view_xcell', $1) as on`, [studioId]);
  return row!.on;
}
