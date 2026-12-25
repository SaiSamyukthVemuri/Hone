import { vi } from "vitest";
import { matchesPostgrestOr } from "../../fixtures/postgrest-or-filter";
import type { JourneyInput, JourneyStudio } from "@/lib/message-preview/journey";

// One in-memory database and two captured providers. The senders, gates, claims
// and templates that run on top of them are the real ones.

export const IDS = {
  studio: "22222222-2222-4222-8222-222222222222",
  client: "33333333-3333-4333-8333-333333333333",
  practitioner: "44444444-4444-4444-8444-444444444444",
  service: "55555555-5555-4555-8555-555555555555",
  appointment: "66666666-6666-4666-8666-666666666666",
  successor: "77777777-7777-4777-8777-777777777777",
  hold: "88888888-8888-4888-8888-888888888888",
  message: "0b8f1c1e-6a52-4c0e-9f3e-2f6c3c1a7d10",
};
export const CLIENT_EMAIL = "client@example.test";
export const CLIENT_PHONE = "+16045550199";
export const PRE_CARE = "Synthetic pre-care sentence";

type Row = Record<string, unknown>;
type Answer = { data: unknown; error: unknown; count?: number };
export type Sent = { channel: "email" | "text"; atMs: number; subject: string; body: string };

export const world = {
  tables: {} as Record<string, Row[]>,
  sent: [] as Sent[],
  attempts: { email: 0, text: 0 },
  after: [] as Array<() => unknown>,
  textAnswer: "accepted" as "accepted" | "refused" | "unclear",
  heldStartsAt: "",
};

const read = (row: Row, path: string) => path.split(".").reduce<unknown>((v, k) => (v as Row | null | undefined)?.[k], row);
const related = (table: string, id: unknown) => world.tables[table]?.find((r) => r.id === id) ?? null;

function hydrate(table: string, row: Row): Row {
  if (table !== "appointments") return { ...row };
  return {
    ...row,
    service: related("services", row.service_id),
    studio: related("studios", row.studio_id),
    client: related("clients", row.client_id),
    practitioner: related("practitioners", row.practitioner_id),
  };
}

const comparable = (v: unknown) => (typeof v === "string" && /^\d{4}-\d\d-\d\dT/.test(v) ? Date.parse(v) : v) as number;

export function query(table: string) {
  const tests: Array<(row: Row) => boolean> = [];
  let patch: Row | null = null;
  let inserted: Row[] | null = null;
  const run = (): Row[] => {
    const rows = (world.tables[table] ??= []);
    if (inserted) {
      rows.push(...inserted);
      return inserted;
    }
    const hits = rows.filter((r) => tests.every((t) => t(hydrate(table, r))));
    if (patch) hits.forEach((r) => Object.assign(r, patch));
    return hits.map((r) => hydrate(table, r));
  };
  const b: Record<string, unknown> = {};
  for (const m of ["select", "order", "limit", "abortSignal", "range"]) b[m] = () => b;
  const where = (t: (row: Row) => boolean) => { tests.push(t); return b; };
  b.eq = (c: string, v: unknown) => where((r) => (c === "normalized_email" ? r.email === v : read(r, c) === v));
  b.is = (c: string, v: unknown) => where((r) => (read(r, c) ?? null) === v);
  b.not = (c: string) => where((r) => (read(r, c) ?? null) !== null);
  b.in = (c: string, v: unknown[]) => where((r) => v.includes(read(r, c)));
  b.filter = () => b;
  b.lt = (c: string, v: unknown) => where((r) => comparable(read(r, c)) < comparable(v));
  b.gt = (c: string, v: unknown) => where((r) => comparable(read(r, c)) > comparable(v));
  b.gte = (c: string, v: unknown) => where((r) => comparable(read(r, c)) >= comparable(v));
  b.lte = (c: string, v: unknown) => where((r) => comparable(read(r, c)) <= comparable(v));
  b.or = (expr: string) => where((r) => matchesPostgrestOr(expr, r as never));
  b.insert = (v: Row | Row[]) => { inserted = [v].flat().map((r, i) => ({ id: `99999999-9999-4999-8999-${String((world.tables[table]?.length ?? 0) + i).padStart(12, "0")}`, created_at: new Date().toISOString(), deleted_at: null, ...(table === "client_intake_forms" ? { status: "in_progress" } : {}), ...r })); return b; };
  b.update = (v: Row) => { patch = v; return b; };
  b.single = b.maybeSingle = async () => ({ data: run()[0] ?? null, error: null });
  b.then = (ok: (a: Answer) => unknown, bad: (e: unknown) => unknown) => Promise.resolve().then(() => { const data = run(); return { data, error: null, count: data.length }; }).then(ok, bad);
  return b;
}

function appointment(id: unknown): Row {
  const row = world.tables.appointments?.find((r) => r.id === id);
  if (!row) throw new Error("no such synthetic appointment");
  return row;
}

function settle(row: Row, prefix: string, success: boolean) {
  row[`${prefix}_send_attempts`] = Number(row[`${prefix}_send_attempts`] ?? 0) + 1;
  row[`${prefix}_claimed_at`] = null;
  if (success) row[`${prefix}_sent_at`] = new Date().toISOString();
}

const claim = (row: Row, prefix: string): boolean => {
  if (row[`${prefix}_sent_at`] || row[`${prefix}_claimed_at`]) return false;
  row[`${prefix}_claimed_at`] = new Date().toISOString();
  return true;
};

const reminderPrefix = (a: Row) => `${a.p_channel === "sms" ? "sms_" : ""}${a.p_kind}`;

const prospect = () => {
  const client = related("clients", IDS.client)!;
  return { phone: client.phone, sms_consent_at: client.sms_consent_at, sms_opted_out_at: client.sms_opted_out_at, mobile_verified_at: null };
};
const waitlistClaim = (extra: Row = {}) => related("studios", IDS.studio)!.send_waitlist_invitation_sms === true
  ? [{ result: "claimed", message_id: IDS.message, ...prospect(), ...extra }]
  : [{ result: "studio_disabled" }];

function book(args: Row): Row {
  world.tables.appointments = [appointmentRow(String(args.p_starts_at ?? world.heldStartsAt))];
  if (args.p_sms_consent_at) related("clients", IDS.client)!.sms_consent_at = args.p_sms_consent_at;
  const row = world.tables.appointments[0]!;
  return { result: "created", appointment_id: row.id, client_id: IDS.client, practitioner_id: IDS.practitioner, created_at: row.created_at, starts_at: row.starts_at, ends_at: row.ends_at, duration_minutes: 45 };
}

const RPC: Record<string, (a: Row) => unknown> = {
  claim_email_send: (a) => claim(appointment(a.p_appointment_id), String(a.p_email_type)),
  record_email_result: (a) => { settle(appointment(a.p_appointment_id), String(a.p_email_type), a.p_success === true); return null; },
  claim_sms_send: (a) => claim(appointment(a.p_appointment_id), `sms_${a.p_sms_type}`),
  claim_reminder_sms_send: (a) => {
    const row = appointment(a.p_appointment_id);
    const start = Date.parse(String(row.starts_at));
    if (start < Date.parse(String(a.p_window_start)) || start > Date.parse(String(a.p_window_end))) return [{ result: "outside_window", starts_at: row.starts_at }];
    return [{ result: claim(row, `sms_${a.p_sms_type}`) ? "claimed" : "not_claimed", starts_at: row.starts_at }];
  },
  claim_appointment_reminder_v2: (a) => {
    const row = appointment(a.p_appointment_id);
    const start = Date.parse(String(row.starts_at));
    if (start < Date.parse(String(a.p_window_start)) || start > Date.parse(String(a.p_window_end))) return [{ result: "outside_window" }];
    return [claim(row, reminderPrefix(a)) ? { result: "claimed", starts_at: row.starts_at, generation: 1, claim_token: "synthetic" } : { result: "not_claimed" }];
  },
  appointment_reminder_claim_is_current: () => true,
  record_appointment_reminder_v2: (a) => { settle(appointment(a.p_appointment_id), reminderPrefix(a), a.p_success === true); return null; },
  resolve_approved_studio_sms_sender: () => [{ messaging_service_sid: `MG${"7".repeat(32)}`, phone_number: "+15550001111" }],
  record_sms_result: (a) => { settle(appointment(a.p_appointment_id), `sms_${a.p_sms_type}`, a.p_success === true); return null; },
  mark_reminder_email_fallback_due: (a) => {
    const row = appointment(a.p_appointment_id);
    if (row.starts_at !== a.p_starts_at) return false;
    Object.assign(row, { [`sms_reminder_${a.p_kind}_fallback_due_at`]: new Date().toISOString(), [`sms_reminder_${a.p_kind}_fallback_starts_at`]: a.p_starts_at });
    return true;
  },
  begin_appointment_sms_message: () => IDS.message,
  settle_sms_message: () => "settled",
  take_refused_text_fallbacks: () => [],
  claim_waitlist_join_ack_sms: () => waitlistClaim(),
  claim_waitlist_invitation_sms: () => waitlistClaim({ expires_at: new Date(Date.now() + 86_400_000).toISOString() }),
  create_internal_appointment_v2: (a) => [book(a)],
  create_public_appointment: (a) => [book(a)],
  create_public_appointment_for_new_client: (a) => [book(a)],
  redeem_and_book_waitlist_invitation: (a) => [{ ...book(a), result: "created_and_converted" }],
  confirm_public_booking_hold_with_policy: (a) => [book(a)],
  reschedule_appointment_v2: (a) => {
    const old = appointment(a.p_original_appointment_id);
    const next: Row = { ...appointmentRow(String(a.p_new_starts_at)), id: IDS.successor };
    world.tables.appointments!.push(next);
    return [{ result: "success", original_appointment_id: old.id, new_appointment_id: next.id, studio_id: IDS.studio, client_id: IDS.client, service_id: IDS.service, practitioner_id: IDS.practitioner, original_starts_at: old.starts_at, starts_at: next.starts_at, ends_at: next.ends_at, duration_minutes: 45, created_at: next.created_at, policy_acknowledgement_id: null }];
  },
  claim_postcare_send: () => [{ result: "claimed", claimed_at: new Date().toISOString() }],
  settle_postcare_send: () => [{ result: "settled" }],
  mark_appointment_complete: (a) => { appointment(a.p_appointment_id).status = "completed"; return null; },
  mark_appointment_no_show: () => "marked",
  public_cancel_appointment_with_token: () => [{ result: "cancelled", studio_id: IDS.studio }],
  practitioner_cancel_appointment: () => "cancelled",
  booking_card_requirement_met: () => true,
  waitlist_closed_invited_booking_enabled: () => true,
  join_new_client_waitlist_with_phone_and_sms_answer: () => [{ result: "created", entry_id: IDS.message }],
};

export const admin = {
  from: query,
  rpc: (fn: string, args: Row = {}) => {
    const run = RPC[fn];
    const answer: Answer = run ? { data: run(args), error: null } : { data: null, error: { code: "PGRST202", message: `Could not find the function public.${fn}(p) in the schema cache` } };
    const p = Promise.resolve(answer) as Promise<Answer> & { abortSignal?: () => Promise<Answer> };
    p.abortSignal = () => p;
    return p;
  },
};

export const emailTransport = {
  emails: {
    send: async (p: { to: string; subject: string; html: string }) => {
      if (p.to === CLIENT_EMAIL) {
        world.attempts.email += 1;
        world.sent.push({ channel: "email", atMs: Date.now(), subject: p.subject, body: p.html });
      }
      return { data: { id: "synthetic-email" }, error: null };
    },
  },
};

export const textProvider = async (_url: unknown, init?: { body?: unknown }) => {
  const body = new URLSearchParams(String(init?.body ?? ""));
  if (body.get("To") !== CLIENT_PHONE) throw new Error("a text went somewhere unexpected");
  world.attempts.text += 1;
  if (world.textAnswer === "unclear") throw new TypeError("socket closed");
  if (world.textAnswer === "refused") return new Response(JSON.stringify({ code: 20429 }), { status: 429 });
  world.sent.push({ channel: "text", atMs: Date.now(), subject: "", body: body.get("Body") ?? "" });
  return new Response(JSON.stringify({ sid: `SM${"3c".repeat(16)}` }), { status: 201 });
};

export function appointmentRow(startsAt: string): Row {
  const row: Row = {
    id: IDS.appointment, studio_id: IDS.studio, client_id: IDS.client, service_id: IDS.service, practitioner_id: IDS.practitioner,
    status: "confirmed", starts_at: startsAt, ends_at: new Date(Date.parse(startsAt) + 45 * 60_000).toISOString(), duration_minutes: 45, created_at: new Date().toISOString(),
  };
  for (const p of ["reminder_24h", "reminder_2h", "sms_reminder_24h", "sms_reminder_2h", "sms_confirmation"]) {
    Object.assign(row, { [`${p}_sent_at`]: null, [`${p}_claimed_at`]: null, [`${p}_send_attempts`]: 0 });
  }
  return row;
}

export const BASE_STUDIO: JourneyStudio & Row = {
  id: IDS.studio,
  name: "Willow Studio",
  slug: "willow-studio",
  owner_email: "owner@example.test",
  address: null,
  timezone: "America/Toronto",
  default_appointment_duration_minutes: 45,
  buffer_minutes: 0,
  public_booking_horizon_months: 6,
  show_treatment_time_to_clients: false,
  notify_practitioner_on_new_booking: true,
  booking_all_card_mode: null,
  send_confirmation_emails: true,
  send_confirmation_sms: true,
  send_24h_reminders: true,
  send_24h_sms_reminders: true,
  send_2h_reminders: true,
  send_2h_sms_reminders: true,
  send_intake_reminders: true,
  send_waitlist_invitation_sms: true,
  booking_intake_policy: "before_confirmation",
  booking_steps_v6_enabled: false,
  postcare_delivery_mode: "auto_on_complete",
  postcare_aftercare_text: "Synthetic aftercare sentence",
  client_cancellation_enabled: true,
  client_reschedule_enabled: true,
  client_portal_enabled: true,
  studio_managed_appointments: false,
  confirmation_email_fallback: false,
  reminder_24h_email_fallback: false,
  reminder_2h_email_fallback: false,
  send_card_declined_email: false,
};

export type Case = Omit<Partial<JourneyInput>, "studio"> & { studio?: Row };

export function inputFor(c: Case = {}): JourneyInput {
  return {
    admission: "open", invitedMayBook: true, path: "studio_booked",
    startsAtMs: Date.parse("2027-01-13T16:00:00.000Z"), nowMs: Date.parse("2027-01-04T15:00:00.000Z"),
    intake: "none", agreedToTexts: true, textsHeld: false, canAsk: { toSign: true, recordedReceipt: true },
    ...c,
    service: { name: "Consultation", modality: "consultation", hasPreCare: true, ...c.service },
    studio: { ...BASE_STUDIO, ...c.studio } as JourneyStudio,
  };
}

export function seed(input: JourneyInput) {
  vi.setSystemTime(new Date(input.nowMs));
  Object.assign(world, { sent: [], attempts: { email: 0, text: 0 }, after: [], textAnswer: "accepted" });
  world.heldStartsAt = new Date(input.startsAtMs).toISOString();
  world.tables = {
    studios: [{ ...input.studio, new_client_admission_mode: input.admission, new_client_admission_mode_set_at: "2026-01-01T00:00:00.000Z" }],
    clients: [{ id: IDS.client, studio_id: IDS.studio, name: "Synthetic Client", email: CLIENT_EMAIL, pending_email: null, phone: CLIENT_PHONE, sms_consent_at: input.agreedToTexts ? "2026-09-01T00:00:00.000Z" : null, sms_opted_out_at: null, archived_at: null }],
    services: [{ id: IDS.service, studio_id: IDS.studio, active: true, name: input.service.name, modality: input.service.modality, default_duration_minutes: 45, pre_care_instructions: input.service.hasPreCare ? PRE_CARE : null }],
    practitioners: [{ id: IDS.practitioner, studio_id: IDS.studio, user_id: "synthetic-user", active: true, role: "owner", display_name: "Synthetic Practitioner", email: "practitioner@example.test" }],
    client_intake_forms: input.intake === "none" ? [] : [{ id: "form-1", studio_id: IDS.studio, client_id: IDS.client, status: input.intake === "finished" ? "submitted" : "in_progress", deleted_at: null, created_at: "2026-09-01T00:00:00.000Z" }],
    client_reminder_preferences: [],
    payment_charge_attempts: [],
    appointments: [],
  };
}

export async function settleAfter() {
  while (world.after.length) await world.after.shift()!();
}

export const has = {
  intakeLink: (s: Sent) => s.body.includes("/intake/"),
  preCare: (s: Sent) => s.body.includes(PRE_CARE),
};
