import { spawnSync } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";
import type { ReactNode } from "react";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { E2E_SERVICE_ROLE_KEY, E2E_SUPABASE_URL } from "../../../../e2e/helpers/local-env";
// @ts-expect-error -- a plain .mjs operator script with no type declarations
import { compareContinuity } from "../../../../scripts/sms-continuity-check.mjs";
import { adminQuery, closePool, resolveLocalDbUrl } from "../../helpers/harness";
import { EXPECTED, EXPECTED_ALERTS, EXPECTED_WAITLIST, REFUSED_US_TEXTS, RELEASE, TWO_HOUR_TEXTS, US_STUDIO_TEXTS, type Person, type Stage, type WaitlistPerson } from "./expected";
import { RECOVERY, ROLLBACK, runbookSql } from "./runbook-sql";
import {
  addClient, AUTH_TOKEN, book, CA_ACCOUNT, changePhone, fakeProviders, inviteAgain, kindOf, loadWorld, newSid, openUsStudio, ORIGIN, reservePhones, saveResult, saveWorld,
  seedWorld, setAdmission, SHARED_NUMBER, twilioRequest, US_ACCOUNT, US_ACCOUNT_KEY, US_NUMBER, US_SUBACCOUNT, wordingOf, zoneAtNight, type Kind, type Provider, type World,
} from "./world";

const STAGE = process.env.REHEARSAL_STAGE as Stage;
const RELEASE_NOW = RELEASE[STAGE];
if (!RELEASE_NOW) throw new Error("REHEARSAL_STAGE names no stage");
const ROOT = path.resolve(__dirname, "../../../..");

const session = vi.hoisted(() => ({ userId: "", studioId: "" }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-real-ip": "192.0.2.1" }), cookies: async () => ({ getAll: () => [], get: () => undefined, set: () => undefined }) }));
vi.mock("next/cache", async (original) => ({ ...(await original<object>()), revalidatePath: () => undefined, revalidateTag: () => undefined }));
vi.mock("next/navigation", async (original) => ({ ...(await original<object>()), useRouter: () => ({ refresh: () => undefined }) }));
// The reminder job keeps its place in Redis, which no stage has: every run starts fresh and reads the real database.
vi.mock("@/lib/cron/reminder-scan-coordinator", async (original) => ({
  ...(await original<object>()),
  createUpstashReminderScanCoordinator: () => ({
    acquire: async () => "rehearsal", rotation: async () => ({ version: 1, next: "email24h", known: [] }), checkpoint: async () => null,
    renew: async () => true, save: async () => true, release: async () => undefined,
  }),
}));
const memberClient = () => {
  const part = (v: object) => Buffer.from(JSON.stringify(v)).toString("base64url");
  const claims = `${part({ alg: "HS256", typ: "JWT" })}.${part({ sub: session.userId, role: "authenticated", aud: "authenticated", exp: Math.floor(Date.now() / 1000) + 3600 })}`;
  // The published secret of every local Supabase stack.
  const jwt = `${claims}.${createHmac("sha256", "super-secret-jwt-token-with-at-least-32-characters-long").update(claims).digest("base64url")}`;
  return createClient(E2E_SUPABASE_URL, E2E_SERVICE_ROLE_KEY, { global: { headers: { Authorization: `Bearer ${jwt}` } }, auth: { persistSession: false } });
};
const signedInOwner = async () => {
  const studio = (await adminQuery("select to_jsonb(s) as s from public.studios s where id = $1", [session.studioId])).rows[0]!.s;
  const practitioner = (await adminQuery("select to_jsonb(p) as p from public.practitioners p where studio_id = $1 and role = 'owner'", [session.studioId])).rows[0]!.p;
  return { studio, practitioner };
};
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => memberClient() }));
vi.mock("@/lib/supabase/queries", async (original) => ({ ...(await original<object>()), requirePractitionerWithStudio: () => signedInOwner(), getCurrentPractitionerWithStudio: () => signedInOwner() }));

const admin = createClient(E2E_SUPABASE_URL, E2E_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
let w: World;
let provider: Provider;
const found: Record<string, unknown> = {};

const US_ACCOUNT_SET = { TWILIO_HONE_ACCOUNT_SID: US_ACCOUNT, TWILIO_HONE_AUTH_TOKEN: US_ACCOUNT_KEY };
const US_ACCOUNT_ON = { ...US_ACCOUNT_SET, TWILIO_HONE_REGISTRATION_ENABLED: "true", TWILIO_HONE_SENDING_ENABLED: "true" };
const US_SETTINGS: Partial<Record<Stage, Record<string, string>>> = {
  "7-us-account-present": US_ACCOUNT_SET, "8-us-account-on": US_ACCOUNT_ON, "9-us-account-failing": US_ACCOUNT_ON, "10-rolled-back-after-us-texts": US_ACCOUNT_SET,
};

const productionEnv = () => {
  for (const name of Object.keys(process.env)) if (/^TWILIO_(HONE|US)_/.test(name)) delete process.env[name];
  for (const name of ["VERCEL", "VERCEL_ENV", "TWILIO_MESSAGING_SERVICE_SID", "TWILIO_VERIFY_SERVICE_SID", "SMS_PHONE_HASH_KEYS", "SMS_PHONE_HASH_ACTIVE_KEY", "HONE_SMS_STUDIO_ALLOWLIST", "HONE_SMS_SHARED_SENDER_COUNTRIES", "HONE_SMS_SHARED_NUMBER_HOLD_UNTIL", "OPS_ALERT_EMAILS", "UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN"]) delete process.env[name];
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: E2E_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY: E2E_SERVICE_ROLE_KEY, NEXT_PUBLIC_APP_ORIGIN: ORIGIN,
    TWILIO_ACCOUNT_SID: CA_ACCOUNT, TWILIO_AUTH_TOKEN: AUTH_TOKEN, TWILIO_FROM_NUMBER: SHARED_NUMBER, TWILIO_WEBHOOK_BASE_URL: ORIGIN,
    RESEND_API_KEY: "re_rehearsal", CRON_SECRET: "rehearsal-cron", APPOINTMENT_SIGNING_SECRET: "rehearsal-appointment", INTAKE_SIGNING_SECRET: "rehearsal-intake", PORTAL_FINGERPRINT_SALT: "rehearsal-salt",
  }, US_SETTINGS[STAGE]);
};

beforeAll(async () => {
  productionEnv();
  provider = fakeProviders(E2E_SUPABASE_URL);
  provider.usAccountDown = STAGE === "9-us-account-failing";
  w = loadWorld() ?? (await seedWorld());
  provider.received = w.received ??= [];
  reservePhones(w);
  session.userId = w.studio.userId;
  session.studioId = w.studio.studioId;
  w.times[`${STAGE} start`] = new Date().toISOString();
  if (RELEASE_NOW !== "today") process.env.HONE_SMS_STUDIO_ALLOWLIST = w.studio.studioId;
  // Constraint: without a phone key the release records no STOP and no START (0738).
  w.phone_keys ??= JSON.stringify({ first: randomBytes(32).toString("base64") });
  if (RELEASE_NOW !== "today") Object.assign(process.env, { SMS_PHONE_HASH_KEYS: w.phone_keys, SMS_PHONE_HASH_ACTIVE_KEY: "first" });
  if (RELEASE_NOW !== "today" && process.env.REHEARSAL_HOLD_UNTIL) process.env.HONE_SMS_SHARED_NUMBER_HOLD_UNTIL = process.env.REHEARSAL_HOLD_UNTIL;
  for (const level of ["log", "warn", "error", "info"] as const) vi.spyOn(console, level).mockImplementation(() => undefined);
});
afterAll(async () => {
  saveWorld(w);
  saveResult(STAGE, found);
  await closePool();
});

const person = (name: Person) => {
  const p = w.people[name];
  if (!p) throw new Error(`no ${name} yet`);
  return p;
};
const nameFor = (to: string) => Object.entries(w.people).find(([, p]) => p.phone === to)?.[0] ?? Object.entries(w.waitlist).find(([, p]) => p.phone === to)?.[0] ?? "someone else";
const tally = (kind: string, texts: Provider["texts"]) => {
  const out: Record<string, number> = {};
  for (const t of texts) if (kindOf(t.body) === kind) out[nameFor(t.to)] = (out[nameFor(t.to)] ?? 0) + 1;
  return out;
};
const BOOKED_ON_THE_FORM = new Set<string>(["agreed_in_the_gap", "agreed_on_new", "agreed_in_the_rollback"] satisfies Person[]);
const sentOnly = (row: Record<string, number>) => Object.fromEntries(Object.entries(row).filter(([, n]) => n > 0));

async function runReminders() {
  const { GET } = await import("@/app/api/cron/appointment-reminders/route");
  const res = await GET(new Request(`${ORIGIN}/api/cron/appointment-reminders`, { headers: { authorization: "Bearer rehearsal-cron" } }));
  expect(res.status, await res.clone().text()).toBe(200);
  return provider.take();
}
async function confirm(clientId: string, appointment: { id: string; startsAt: Date }) {
  const { sendBookingConfirmationSmsToClient } = await import("@/lib/sms/send-appointment");
  const studio = (await adminQuery("select to_jsonb(s) as s from public.studios s where id = $1", [w.studio.studioId])).rows[0]!.s;
  const client = (await adminQuery("select phone, sms_consent_at, sms_opted_out_at, sms_opt_out_source from public.clients where id = $1", [clientId])).rows[0]!;
  return sendBookingConfirmationSmsToClient({ admin, appointmentId: appointment.id, startsAt: appointment.startsAt, timezone: w.timezone, studio, client, intakeUrl: null, manageUrl: `${ORIGIN}/manage/x` } as never);
}
async function inbound(from: string, body: string, sid = newSid()) {
  const { POST } = await import("@/app/api/twilio/inbound-sms/route");
  if (!provider.received.some((m) => m.sid === sid)) provider.received.push({ account: CA_ACCOUNT, sid, from, body });
  const res = await POST(twilioRequest("/api/twilio/inbound-sms", { From: from, To: SHARED_NUMBER, Body: body, MessageSid: sid }));
  expect(res.status).toBe(200);
  return /<Message>([\s\S]*)<\/Message>/.exec(await res.text())?.[1] ?? "";
}
async function report(callback: string, sid: string, status: string, error?: string) {
  const url = new URL(callback);
  const { POST } = await import("@/app/api/twilio/message-status/route");
  const res = await POST(twilioRequest(url.pathname + url.search, { MessageSid: sid, MessageStatus: status, ...(error ? { ErrorCode: error } : {}) }));
  expect(res.status).toBe(200);
}

// The booking form as a client's browser submits it to this release.
async function bookOnTheForm(name: Person, agrees: boolean) {
  const email = `rehearsal-${name.replace(/_/g, "-")}@harness.local`;
  const spare = await addClient(w, { consented: false, email: false });
  await adminQuery("delete from public.clients where id = $1", [spare.id]);
  const slots = await import("@/app/book/[slug]/actions");
  const slug = `rehearsal-${w.studio.studioId.slice(0, 8)}`;
  const next = await slots.fetchNextAvailableDateAction({ slug, serviceId: w.serviceId, fromDate: new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10) });
  if (!next.ok || !next.date) throw new Error(`no open day: ${JSON.stringify(next)}`);
  const day = await slots.fetchPublicSlotsAction({ slug, serviceId: w.serviceId, date: next.date });
  if (!day.ok || !day.slots[0]) throw new Error(`no open time: ${JSON.stringify(day)}`);
  const form = new FormData();
  const fields: Record<string, string> = { slug, service_id: w.serviceId, starts_at: new Date(day.slots[0].start).toISOString(), client_type: "new", name: "Rehearsal Booker", email, phone: spare.phone, ...(agrees ? { sms_consent: "true" } : {}) };
  if (agrees && RELEASE_NOW !== "today") {
    const copy = (await import("@/lib/sms/appointment-sms-copy")) as unknown as Record<string, string>;
    fields[copy.APPOINTMENT_SMS_CONSENT_VERSION_FIELD!] = `${copy.APPOINTMENT_SMS_CONSENT_VERSION_V2} Text me appointment confirmations and reminders from Hone on behalf of Cedar Lane Studio.`;
  }
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  await setAdmission(w, "open");
  const booked = await slots.publicBookAppointmentAction(form);
  await setAdmission(w, "waitlist");
  expect(booked).toMatchObject({ ok: true });
  const row = (await adminQuery("select id, phone from public.clients where studio_id = $1 and coalesce(email, pending_email) = $2", [w.studio.studioId, email])).rows[0]!;
  w.people[name] = { id: String(row.id), phone: spare.phone, email };
  const { texts, emails } = provider.take();
  return { booked, confirmations: tally("confirmation", texts), emailed: emails.includes(email) };
}
const agreeOnTheBookingForm = (name: Person) => bookOnTheForm(name, true);

// What staff do with today's application between two parts of the release: move one visit and cancel another.
async function staffMoveAndCancel() {
  const { moveAppointmentAction } = await import("@/app/(app)/calendar/move-appointment-actions");
  const { cancelAppointmentAction } = await import("@/app/(app)/calendar/actions");
  const moved = await book(w, person("agreed").id, "in_36_hours");
  const cancelled = await book(w, person("agreed").id, "24h");
  const to = new Date(Math.floor((Date.now() + 24 * 60 * 60_000) / 60_000) * 60_000);
  const local = new Intl.DateTimeFormat("sv-SE", { timeZone: w.timezone, dateStyle: "short", timeStyle: "short" }).format(to).split(" ");
  const input = {
    appointmentId: moved.id, expectedStartsAt: moved.startsAt.toISOString(), expectedEndsAt: new Date(moved.startsAt.getTime() + 30 * 60_000).toISOString(),
    localDate: local[0]!, localTime: local[1]!, mode: "custom_time" as const, outsideAvailabilityConfirmed: true,
  };
  const first = await moveAppointmentAction(input);
  // The client has other visits that day, so the application may ask first; staff keep both.
  const asked = !first.ok && "code" in first && first.code === "same_day" ? first.sameDay.ack : null;
  const move = asked === null ? first : await moveAppointmentAction({ ...input, sameDayAck: asked });
  const afterMove = provider.take();
  const form = new FormData();
  form.set("appointment_id", cancelled.id);
  const cancel = await cancelAppointmentAction(form);
  const afterCancel = provider.take();
  const saved = (await adminQuery("select id, status, starts_at from public.appointments where id = any($1::uuid[])", [[moved.id, cancelled.id]])).rows;
  const row = (id: string) => saved.find((r) => r.id === id)!;
  const reminded = (await runReminders()).texts;
  found.staff = {
    move: [move.ok, row(moved.id).status, new Date(String(row(moved.id).starts_at)).toISOString() === to.toISOString()],
    cancel: [cancel.ok, row(cancelled.id).status],
    emails: [afterMove.emails.includes(person("agreed").email!), afterCancel.emails.includes(person("agreed").email!)],
    texts: afterMove.texts.length + afterCancel.texts.length,
    reminded: tally("24h", reminded),
  };
  // One reminder: for the moved visit at its new time, none for the cancelled one.
  expect(found.staff, JSON.stringify([move, cancel])).toEqual({ move: [true, "confirmed", true], cancel: [true, "cancelled"], emails: [true, true], texts: 0, reminded: { agreed: 1 } });
}

async function everyone(expected: Partial<Record<Person, number>>) {
  const people = Object.keys(expected) as Person[];
  for (const kind of ["confirmation", "24h", "2h"] as const satisfies readonly Kind[]) {
    for (const name of people) {
      const appointment = await book(w, person(name).id, kind);
      if (kind === "confirmation") await confirm(person(name).id, appointment);
    }
  }
  const confirmations = provider.take().texts;
  const reminders = await runReminders();
  const again = await runReminders();
  const texts = [...confirmations, ...reminders.texts];
  const got = { confirmations: tally("confirmation", texts), reminders_24h: tally("24h", texts), reminders_2h: tally("2h", texts) };
  const emailed = people.filter((name) => person(name).email !== null && reminders.emails.includes(person(name).email!));
  Object.assign(found, { ...got, reminder_emails_to: emailed.sort(), numbers_used: [...new Set(texts.map((t) => t.from ?? t.service))], sent_by_a_second_run: again.texts.length });

  const want = sentOnly(expected as Record<string, number>);
  expect(got).toEqual({ confirmations: want, reminders_24h: want, reminders_2h: TWO_HOUR_TEXTS ? want : {} });
  expect(again.texts, "a second run sends nothing").toEqual([]);
  expect(new Set(texts.map((t) => `${t.account}|${t.from}|${t.service}`))).toEqual(new Set([`${CA_ACCOUNT}|${SHARED_NUMBER}|null`]));
  // The reminder email goes to everyone with an address, texted or not.
  expect(emailed.sort()).toEqual(people.filter((name) => person(name).email !== null).sort());

  // A client who booked on the form still has an intake form to fill in, and today's reminders ask for it.
  const wordingFor = (onTheForm: boolean) =>
    Object.fromEntries((["confirmation", "24h", "2h"] as const).map((kind) => [kind, [...new Set(texts.filter((t) => kindOf(t.body) === kind && BOOKED_ON_THE_FORM.has(nameFor(t.to)) === onTheForm).map((t) => wordingOf(t.body)))].join(" || ")]));
  found.wording = wordingFor(false);
  w.texts ??= wordingFor(false);
  expect(found.wording, "clients read the same words as before the release").toEqual(w.texts);
  if (people.some((name) => BOOKED_ON_THE_FORM.has(name))) {
    found.wording_with_intake = wordingFor(true);
    w.textsWithIntake ??= wordingFor(true);
    expect(found.wording_with_intake, "and so do clients with an intake form to fill in").toEqual(w.textsWithIntake);
  }

  for (const t of texts) {
    const toUs = nameFor(t.to) === "agreed_us_phone";
    await report(t.callback!, t.sid, "sent");
    await report(t.callback!, t.sid, toUs ? "undelivered" : "delivered", toUs ? "30034" : undefined);
  }
}

async function waitlist(expected: Record<WaitlistPerson, number>) {
  const { sendWaitlistInvitationSms } = await import("@/lib/waitlist/delivery/sms");
  const invite = async (name: WaitlistPerson, timezone: string) => {
    const invitationId = await inviteAgain(w, w.waitlist[name]);
    const outcome = await sendWaitlistInvitationSms({ admin, studio: { id: w.studio.studioId, name: "Cedar Lane Studio", timezone }, invitationId, invitationUrl: `${ORIGIN}/invitation/x` });
    return { outcome, texts: provider.take().texts };
  };
  const got: Record<string, number> = {};
  for (const name of Object.keys(expected) as WaitlistPerson[]) {
    const { texts } = await invite(name, w.timezone);
    got[name] = texts.length;
    for (const t of texts) expect([t.from, wordingOf(t.body)]).toEqual([SHARED_NUMBER, "Cedar Lane Studio: you're invited to book a consultation from the waitlist. Choose a time by <when>: <link> Do not reply here except STOP to opt out."]);
  }
  const atNight = await invite("answered_yes", zoneAtNight());
  Object.assign(found, { waitlist: got, waitlist_text_at_3_am: atNight.texts.length });
  expect(got).toEqual(expected);
  expect(atNight.texts.length, "only today's application texts a waitlist invitation at night").toBe(RELEASE_NOW === "today" ? 1 : 0);
}

// What the previous stage left: a reminder that was due and not yet sent, and one another process has claimed and not finished.
async function acrossTheSwitch(expectedToSend: Record<string, number>, twoHourRemindersToo: Record<string, number> = {}) {
  const claimed = await book(w, person("agreed_no_email").id, "24h");
  const window = [claimed.id, "reminder_24h", new Date(Date.now()).toISOString(), new Date(Date.now() + 2 * 86_400_000).toISOString()];
  expect((await adminQuery("select result from public.claim_reminder_sms_send($1, $2, $3, $4)", window)).rows[0]!.result).toBe("claimed");
  const { texts } = await runReminders();
  found.sent_first_after_the_switch = { reminders_24h: tally("24h", texts), reminders_2h: tally("2h", texts) };
  expect(found.sent_first_after_the_switch, "nothing the other release sent goes again").toEqual({ reminders_24h: expectedToSend, reminders_2h: TWO_HOUR_TEXTS ? twoHourRemindersToo : {} });
  await adminQuery("select public.record_sms_result($1, 'reminder_24h', true)", [claimed.id]);
}
const leaveOneReminderUnsent = async (...names: Person[]) => {
  for (const name of names) await book(w, person(name).id, "24h");
};

const script = (name: string, args: string[], env: Record<string, string> = {}) => {
  const r = spawnSync(process.execPath, [path.join(ROOT, "scripts", name), ...args], { encoding: "utf8", cwd: ROOT, env: { PATH: process.env.PATH ?? "", HONE_OPS_DB_URL: resolveLocalDbUrl(), ...env } as unknown as NodeJS.ProcessEnv });
  return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
};

// Constraint: once the ledger holds a hashed row the database refuses the runbook's plain write, so the hashes the application makes go with it.
async function recordStop(phone: string, sid: string) {
  const { ledgerPhoneArgs } = await import("@/lib/sms/phone-hash");
  const hashed = (await adminQuery("select exists (select 1 from public.sms_keyword_events where phone_hash is not null) as yes")).rows[0]!.yes;
  const keyed = ledgerPhoneArgs(phone);
  if (!hashed) return adminQuery(runbookSql(RECOVERY.record, { From: phone, MessageSid: sid }));
  if (!keyed.ok) throw new Error("no phone key");
  return adminQuery("select public.record_sms_keyword(null, $1, 'stop', $2, $3::jsonb, $4, $5::text[])", [phone, sid, JSON.stringify(keyed.args.p_phone_hashes), keyed.args.p_active_key_id, keyed.args.p_key_ids]);
}

async function recoverWhatTheOlderReleaseTook(from: string, to: string, people: Person[], alreadyCopied = 0) {
  const count = async () => (await adminQuery(runbookSql(RECOVERY.count))).rows as { row_kind: string; stamps_with_no_ledger_stop: string }[];
  const missing = async () => Number((await count()).find((r) => r.row_kind === "client")!.stamps_with_no_ledger_stop);
  const before = await missing();
  const ids = (await adminQuery(runbookSql(RECOVERY.find, { start: from }))).rows.map((r) => String(r.message_sid));
  const steps: unknown[] = [];
  for (const sid of ids) {
    const held = (await adminQuery(runbookSql(RECOVERY.hold, { MessageSid: sid }))).rows[0]!.rows_held;
    const phone = provider.received.find((m) => m.sid === sid)!.from;
    const recorded = (await recordStop(phone, sid)).rows[0]!;
    steps.push({ who: nameFor(phone), held: Number(held), recorded: Object.values(recorded)[0] });
  }
  const args = ["--studio", w.studio.studioId, "--from", from, "--to", to];
  const dry = script("sms-consent-gap.mjs", args);
  const applied = script("sms-consent-gap.mjs", [...args, "--apply"]);
  expect(applied.code).toBe(1);
  expect(applied.err).toMatch(/read-only/);
  const repeated = script("sms-consent-gap.mjs", args);
  const result = { stops_missing_before: before, message_ids: ids.length, steps, stops_missing_after: await missing(), consents: [dry, repeated].map((r) => (r.code === 0 ? JSON.parse(r.out) : r)) };
  found.recovery = result;
  expect(result).toMatchObject({
    stops_missing_before: people.length - alreadyCopied, message_ids: people.length, steps: people.map((who) => ({ who, held: 1, recorded: "recorded" })), stops_missing_after: 0,
    consents: [{ missing_from_the_ledger: 1, copied: 0 }, { missing_from_the_ledger: 1, copied: 0 }],
  });
}

async function continuityCheck(phase: "before" | "after", at: string) {
  const sql = script("sms-continuity-check.mjs", ["sql", "--studio", w.studio.studioId, "--phase", phase, "--at", at]);
  expect(sql.code, sql.err).toBe(0);
  return (await adminQuery(sql.out)).rows[0]!.result as Record<string, unknown>;
}

// One run of the reminder job for both studios: the US one, whatever happens on its account, changes nothing for the Canadian one.
async function besideAUsStudio(expected: number) {
  w.us ??= await openUsStudio(w);
  const theirs = await addClient(w, { consented: true, studio: w.us, area: "646" });
  if (RELEASE_NOW === "today") await agreeInPerson(w.us.studioId, theirs);
  else {
    const { recordSmsConsent } = await import("@/lib/sms/consent-ledger-store");
    const agreed = await recordSmsConsent(admin as never, {
      studioId: w.us.studioId, clientId: theirs.id, agreedPhone: theirs.phone, purposes: ["appointment_confirmations", "appointment_reminders"],
      wordingText: "Text me appointment reminders from the studio.", wordingVersion: "appointment_sms_consent_v3", source: "public_booking",
    });
    expect(agreed).toMatchObject({ ok: true });
  }
  const reminder = await book(w, theirs.id, "24h", w.us);
  await book(w, person("agreed").id, "24h");
  provider.requestsTo.length = 0;
  const { texts, emails } = await runReminders();
  const asked = [...provider.requestsTo];
  const fromUs = texts.filter((t) => t.to === theirs.phone);
  found.beside_a_us_studio = { ours: tally("24h", texts.filter((t) => t.to !== theirs.phone)), theirs: fromUs.length, emailed: emails.includes(theirs.email!), asked: { canadian: asked.filter((a) => a === CA_ACCOUNT).length, us: asked.filter((a) => a === US_ACCOUNT || a === US_SUBACCOUNT).length } };
  expect(found.beside_a_us_studio).toMatchObject({ ours: { agreed: 1 }, theirs: expected, emailed: true, ...(STAGE === "7-us-account-present" || STAGE === "10-rolled-back-after-us-texts" ? { asked: { us: 0 } } : {}) });
  expect(fromUs.every((t) => t.account === US_SUBACCOUNT && t.from === US_NUMBER)).toBe(true);
  // Taken off the day, so that no later stage sends it.
  await adminQuery("update public.appointments set status = 'cancelled' where id = $1", [reminder.id]);
  // Constraint: the plan of the US studio has three seats, so each stage gives its seat back.
  await adminQuery("update public.practitioners p set active = false from public.appointments a where a.id = $1 and p.id = a.practitioner_id", [reminder.id]);
}
const withUsAccount = async (stillDue: Record<string, number> = {}) => {
  const stage = STAGE as "8-us-account-on";
  await acrossTheSwitch(STAGE === "7-us-account-present" ? {} : { agreed: 1, ...stillDue }, stillDue);
  // Constraint: one run reads at most 200 appointments and no stage carries its place over. The check above proved that none of the earlier ones is sent again.
  await adminQuery("update public.appointments set status = 'cancelled' where studio_id = $1 and status = 'confirmed' and created_at < $2", [w.studio.studioId, w.times[`${STAGE} start`]]);
  await everyone(EXPECTED[stage]);
  await waitlist(EXPECTED_WAITLIST[stage]);
  await besideAUsStudio(US_STUDIO_TEXTS[STAGE]!);
  await leaveOneReminderUnsent("agreed");
};

// What an operator does before the older application goes live: it reads neither the pause nor the list of studios.
async function stopPausedStudiosBeforeGoingBack() {
  spawnPause(true, w.us!.studioId, "rehearsal: going back after US texts");
  const stillOn = async () => (await adminQuery(runbookSql(ROLLBACK.still_on))).rows.map((r) => String(r.studio_id)).sort();
  const listed = await stillOn();
  for (const id of listed) await adminQuery(runbookSql(ROLLBACK.turn_off, { "studio id": id }));
  found.before_going_back = { paused_with_choices_on: listed.length, left_on: (await stillOn()).length };
  expect(listed).toEqual([w.us!.studioId, w.other.studioId].sort());
  expect(await stillOn()).toEqual([]);
  return stillOn;
}

async function ownerCannotReopenTexts(studio: { userId: string; studioId: string }) {
  const { setStudioSmsSettingsAction } = await import("@/app/(app)/settings/studio/sms-settings-actions");
  const { setWaitlistTextsAction } = await import("@/app/(app)/settings/waitlist/texts-actions");
  const form = new FormData();
  for (const name of ["send_confirmation_sms", "send_24h_sms_reminders", "send_2h_sms_reminders", "send_waitlist_invitation_sms"]) form.set(name, "true");
  Object.assign(session, { userId: studio.userId, studioId: studio.studioId });
  const answers = [await setStudioSmsSettingsAction(form), await setWaitlistTextsAction(form)];
  Object.assign(session, { userId: w.studio.userId, studioId: w.studio.studioId });
  found.owner_turns_texts_on = answers;
  expect(answers).toMatchObject([{ ok: false }, { ok: false }]);
}

async function agreeInPerson(studioId: string, who: { id: string; phone: string }) {
  const result = await adminQuery(
    `select public.record_sms_consent($1, $2, $3,
       '{appointment_confirmations,appointment_reminders}'::public.sms_consent_purpose[],
       'Text me appointment confirmations and reminders from the studio.', 'appointment_sms_consent_v3') as count`,
    [studioId, who.id, who.phone],
  );
  expect(result.rows[0]!.count).toBe(2);
}
const agreePersonally = (name: Person) => agreeInPerson(w.studio.studioId, person(name));

async function reconfirmGap(name: "agreed_in_the_gap" | "agreed_in_the_rollback") {
  expect(tally("24h", (await runReminders()).texts)).toEqual({});
  await agreePersonally(name);
  const sent = tally("24h", (await runReminders()).texts);
  expect(sent).toEqual({ [name]: 1 });
  expect((await runReminders()).texts).toEqual([]);
  found.sent_after_personal_reconfirmation = sent;
}

async function todayBetweenTheParts(stops: Person, books: Person) {
  const stage = STAGE as "1a-today-first-step" | "1b-today-workers-running";
  await acrossTheSwitch({ agreed: 1 });
  found.replies = { STOP: await inbound(person(stops).phone, "STOP") };
  const form = await bookOnTheForm(books, false);
  expect(form).toMatchObject({ confirmations: {}, emailed: true });
  await staffMoveAndCancel();
  await everyone(EXPECTED[stage]);
  await waitlist(EXPECTED_WAITLIST[stage]);
  await leaveOneReminderUnsent("agreed");
}

const HELD_BACK = { agreed_us_phone: 1, changed_phone_after_the_apply: 1, agreed_then_changed_phone: 1 };

const stages: Record<Stage, () => Promise<void>> = {
  "1-today": async () => {
    for (const name of ["stopped", "stopped_then_started", "started_on_new"] as const) await inbound(person(name).phone, "STOP");
    found.replies = { STOP: await inbound(person("stopped").phone, "STOP"), START: await inbound(person("stopped_then_started").phone, "START"), HELP: await inbound(person("agreed").phone, "HELP") };
    await everyone(EXPECTED[STAGE as "1-today"]);
    await waitlist(EXPECTED_WAITLIST[STAGE as "1-today"]);
    for (const name of ["agreed_no_email", "agreed_us_phone", "no_consent", "stopped"] as const) await book(w, person(name).id, "in_36_hours");
    const cancelledLater = await book(w, person("agreed").id, "in_36_hours");
    w.times.check_at = new Date().toISOString();
    w.before = await continuityCheck("before", w.times.check_at);
    found.continuity = w.before;
    expect(w.before).toMatchObject({
      country: "CA",
      switches: { confirmations: true, reminder_24h: true, reminder_2h: TWO_HOUR_TEXTS, waitlist: true },
      textable: { confirmations: 9, reminders: 9, united_states: 1, without_email: 1 },
      waitlist: { sendable: 2, recorded_by_studio: 1 },
      // The two-hour reminders are the two in 36 hours and the nine people whose 24-hour reminder just went.
      due_48h: TWO_HOUR_TEXTS
        ? { reminder_24h: 2, reminder_2h: 11, united_states: 2, without_email: 2 }
        : { reminder_24h: 2, reminder_2h: 0, united_states: 1, without_email: 1 },
      last_7_days: { failed: REFUSED_US_TEXTS },
    });
    // A booking and a cancellation between the two readings must not look like a change in texting.
    await leaveOneReminderUnsent("agreed");
    await adminQuery("update public.appointments set status = 'cancelled', cancelled_at = now() where id = $1", [cancelledLater.id]);
  },
  "1a-today-first-step": () => todayBetweenTheParts("stopped_after_the_first_step", "booked_after_the_first_step"),
  "1b-today-workers-running": () => todayBetweenTheParts("stopped_with_workers_running", "booked_with_workers_running"),
  "2-today-after-migrations": async () => {
    // Taken before anyone does anything new, so only the migrations can have changed it.
    const after = await continuityCheck("after", w.times.check_at!);
    const protectedRead = script("sms-continuity-check.mjs", ["read", "--studio", w.studio.studioId, "--phase", "after", "--at", w.times.check_at!], {
      SMS_PHONE_HASH_KEYS: JSON.stringify({ first: randomBytes(32).toString("base64"), next: randomBytes(32).toString("base64") }),
      SMS_PHONE_HASH_ACTIVE_KEY: "next",
    });
    expect(protectedRead.code, protectedRead.err).toBe(0);
    expect(JSON.parse(protectedRead.out)).toEqual(after);
    const { ok, lines } = compareContinuity(w.before, after) as { ok: boolean; lines: string[] };
    found.before_and_after = lines;
    expect(ok).toBe(false);
    expect(after).toMatchObject({
      textable: { confirmations: 0, reminders: 0, without_email: 0, united_states: 0 },
      due_48h: { reminder_24h: 0, reminder_2h: 0, without_email: 0, united_states: 0 },
    });
    expect(lines.filter((l) => !l.startsWith("same: ")).map((l) => l.split(" ").slice(0, 2).join(" ")).sort()).toEqual([
      "STOP: due_48h.reminder_24h", ...(TWO_HOUR_TEXTS ? ["STOP: due_48h.reminder_2h"] : []),
      "STOP: due_48h.without_email", "STOP: not_textable.stopped", "STOP: textable.confirmations", "STOP: textable.reminders", "STOP: textable.without_email",
      "STOP: waitlist", "STOP: waitlist.sendable", "expected: due_48h.united_states", "expected: textable.united_states",
    ]);
    expect(lines, "two more stopped clients: the STOPs after the first and the second part").toContainEqual(expect.stringMatching(/^STOP: not_textable\.stopped was 3, is 5/));
    for (const name of ["agreed", "agreed_no_email", "agreed_us_phone", "changed_phone_after_the_apply",
      "stopped_on_new", "stopped_in_the_rollback"] as const) await agreePersonally(name);
    await acrossTheSwitch({ agreed: 1 });
    person("changed_phone_after_the_apply").phone = await changePhone(person("changed_phone_after_the_apply").id);
    await inbound(person("stopped_in_the_gap").phone, "STOP");
    const form = await agreeOnTheBookingForm("agreed_in_the_gap");
    expect(form.confirmations).toEqual({ agreed_in_the_gap: 1 });
    await staffMoveAndCancel();
    await everyone(EXPECTED[STAGE as "2-today-after-migrations"]);
    await waitlist(EXPECTED_WAITLIST[STAGE as "2-today-after-migrations"]);
    await leaveOneReminderUnsent("agreed", "agreed_in_the_gap");
  },
  "3-new": async () => {
    // Constraint: a gap stamp stays silent until the client personally reconfirms this number.
    await acrossTheSwitch({ agreed: 1 });
    await recoverWhatTheOlderReleaseTook(w.times["1a-today-first-step start"]!, w.times["3-new start"]!, ["stopped_after_the_first_step", "stopped_with_workers_running", "stopped_in_the_gap"], 1);
    await reconfirmGap("agreed_in_the_gap");

    const registered = script("sms-platform-number.mjs", ["--actor", "rehearsal", "--phone", SHARED_NUMBER]);
    const attributed = script("sms-platform-number.mjs", ["--actor", "rehearsal", "--phone", SHARED_NUMBER, "--attribute-legacy-stops"]);
    found.number_on_record = [registered.out, attributed.out].map((line) => JSON.parse(line));
    const legacyStops = (found.number_on_record as Array<{ rows?: number }>)[1]!.rows;
    expect(legacyStops).toBeGreaterThan(0);
    expect(found.number_on_record).toMatchObject([{ result: "registered" }, { result: "attributed", kept: legacyStops }]);

    found.replies = { STOP: await inbound(person("stopped_on_new").phone, "STOP"), START: await inbound(person("started_on_new").phone, "START"), HELP: await inbound(person("agreed").phone, "HELP") };
    const form = await agreeOnTheBookingForm("agreed_on_new");
    expect(found.replies).toMatchObject({ STOP: "", START: "" });
    expect(form.booked).toMatchObject({ smsConsentNotSaved: false });
    expect(form.confirmations).toEqual({ agreed_on_new: 1 });
    await everyone(EXPECTED[STAGE as "3-new"]);
    await waitlist(EXPECTED_WAITLIST[STAGE as "3-new"]);
    await settingsPage();
    await leaveOneReminderUnsent("agreed", "agreed_on_new");
  },
  "4-rolled-back": async () => {
    // Going back, today's rules also send what the new release held back without texting, if it is still due.
    await acrossTheSwitch({ agreed: 1, agreed_on_new: 1, ...HELD_BACK }, HELD_BACK);
    await inbound(person("stopped_in_the_rollback").phone, "STOP");
    await agreeOnTheBookingForm("agreed_in_the_rollback");
    await everyone(EXPECTED[STAGE as "4-rolled-back"]);
    await waitlist(EXPECTED_WAITLIST[STAGE as "4-rolled-back"]);
    await leaveOneReminderUnsent("agreed", "agreed_in_the_rollback");
  },
  "5-forward-again": async () => {
    await acrossTheSwitch({ agreed: 1 });
    await recoverWhatTheOlderReleaseTook(w.times["4-rolled-back start"]!, w.times["5-forward-again start"]!, ["stopped_in_the_rollback"]);
    await reconfirmGap("agreed_in_the_rollback");
    await everyone(EXPECTED[STAGE as "5-forward-again"]);
    await waitlist(EXPECTED_WAITLIST[STAGE as "5-forward-again"]);
    // A STOP to the shared number before its set day blocks every number, and no START undoes it.
    found.reply_to_start = await inbound(person("stopped_in_the_rollback").phone, "START");
    expect(found.reply_to_start).toBe("");
    await book(w, person("stopped_in_the_rollback").id, "24h");
    expect(tally("24h", (await runReminders()).texts)).toEqual({});
  },
  "6-failures": failures,
  "7-us-account-present": () => withUsAccount(),
  "8-us-account-on": () => withUsAccount(),
  "9-us-account-failing": () => withUsAccount(),
  "10-rolled-back-after-us-texts": async () => {
    const stillOn = await stopPausedStudiosBeforeGoingBack();
    await ownerCannotReopenTexts(w.us!);
    await withUsAccount(HELD_BACK);
    expect(await stillOn(), "the choices are still off while the older application is live").toEqual([]);
  },
};

async function settingsPage() {
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { default: Page } = await import("@/app/(app)/settings/integrations/text-messaging/page");
  const look = async () => {
    const html = renderToStaticMarkup((await Page()) as ReactNode);
    return {
      view: /data-setup-view="([a-z_]+)"/.exec(html)?.[1],
      heading: /<h3[^>]*>([^<]*)</.exec(html)?.[1],
      number: html.includes("(604) 555-0100"),
      switches: [...html.matchAll(/aria-pressed="(true|false)" aria-label="([^"]+)"/g)].map((m) => `${m[2]}: ${m[1] === "true" ? "on" : "off"}`),
      asks: html.match(/<form|type="checkbox"(?! role="switch")|.{60}(?:Request|approval).{30}/gi) ?? false,
      change_texts_on: (html.match(/<input[^>]*role="switch"[^>]*>/g) ?? []).filter((input) => / checked=/.test(input)).length,
      emails_go_on: html.includes("Your email settings stay the same."),
      promises_email: /email reminders still go out/i.test(html),
    };
  };
  const listed = await look();
  const requests = Number((await adminQuery("select count(*) as n from public.studio_sms_shared_number_requests where studio_id = $1", [w.studio.studioId])).rows[0]!.n);
  session.userId = w.other.userId;
  session.studioId = w.other.studioId;
  const brandNew = await look();
  session.userId = w.studio.userId;
  session.studioId = w.studio.studioId;
  found.settings_page = { listed_studio: listed, requests_on_file: requests, brand_new_canadian_studio: brandNew };
  expect(listed).toEqual({
    view: "ready", heading: "Texting enabled", number: true, asks: false, change_texts_on: 0, emails_go_on: false, promises_email: false,
    switches: ["Booking confirmations: on", "24-hour reminders: on", `2-hour reminders: ${TWO_HOUR_TEXTS ? "on" : "off"}`, "Waitlist notifications: on"],
  });
  expect(requests).toBe(0);
  // Canada is closed on release day: nothing to request, nothing to press, and no word that texts work (owner, 25 Dec 2026).
  expect(brandNew).toEqual({ view: "closed", heading: undefined, number: false, switches: [], asks: false, change_texts_on: 0, emails_go_on: true, promises_email: false });
}

async function failures() {
  await acrossTheSwitch({});
  const gate = (env: Record<string, string>) => {
    const r = script("check-production-env-gates.mjs", [], { VERCEL_ENV: "production", UPSTASH_REDIS_REST_URL: "https://x.invalid", UPSTASH_REDIS_REST_TOKEN: "x", OPS_ALERT_EMAILS: "ops@harness.local", TWILIO_FROM_NUMBER: SHARED_NUMBER,
      SMS_PHONE_HASH_KEYS: JSON.stringify({ first: randomBytes(32).toString("base64") }), SMS_PHONE_HASH_ACTIVE_KEY: "first", ...env });
    return r.code;
  };
  found.build_check = {
    listed: gate({ HONE_SMS_STUDIO_ALLOWLIST: w.studio.studioId }),
    missing: gate({}),
    empty: gate({ HONE_SMS_STUDIO_ALLOWLIST: "" }),
    malformed: gate({ HONE_SMS_STUDIO_ALLOWLIST: "cedar-lane" }),
    number_not_literal: gate({ HONE_SMS_STUDIO_ALLOWLIST: w.studio.studioId, TWILIO_FROM_NUMBER: "604-555-0100" }),
  };
  expect(found.build_check).toEqual({ listed: 0, missing: 1, empty: 1, malformed: 1, number_not_literal: 1 });

  // Each fault stops the text without spending it, and the next run sends it once.
  // A confirmation has no later run, so a failed read there raises one alert with its reason; the reminder is sent later and raises none.
  const recovers = async (name: string, broken: () => void, mended: () => void, confirmationAlert: string | null = null) => {
    const reminder = await book(w, person("agreed").id, "24h");
    const booking = await book(w, person("agreed").id, "confirmation");
    broken();
    await confirm(person("agreed").id, booking);
    const during = await runReminders();
    mended();
    const after = await runReminders();
    const attempts = (await adminQuery("select sms_reminder_24h_send_attempts as n from public.appointments where id = $1", [reminder.id])).rows[0]!.n;
    const told = await adminQuery("select appointment_id, safe_details->>'reason' as reason from public.ops_alerts where event = 'sms_send_failed' and appointment_id = any($1::uuid[])", [[reminder.id, booking.id]]);
    const alerts = told.rows.map((r) => [r.appointment_id === booking.id ? "confirmation" : "reminder", r.reason]);
    const out = { alerts, texts_during: during.texts.length, reminder_email_during: during.emails.includes(person("agreed").email!), reminder_after: tally("24h", after.texts), confirmation_after: tally("confirmation", after.texts), attempts };
    (found.recovers ??= {} as Record<string, unknown>);
    (found.recovers as Record<string, unknown>)[name] = out;
    expect(out, name).toEqual({ alerts: confirmationAlert ? [["confirmation", confirmationAlert]] : [], texts_during: 0, reminder_email_during: true, reminder_after: { agreed: 1 }, confirmation_after: {}, attempts: 1 });
  };
  const listed = w.studio.studioId;
  // As production runs it: these two alerts are raised there only.
  const allowlist = (ids: string | undefined) => () => {
    if (ids === undefined) delete process.env.HONE_SMS_STUDIO_ALLOWLIST;
    else process.env.HONE_SMS_STUDIO_ALLOWLIST = ids;
    if (ids === listed) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = "production";
  };
  await recovers("allowlist_missing_at_run_time", allowlist(undefined), allowlist(listed));
  await recovers("allowlist_names_another_studio", allowlist(w.other.studioId), allowlist(listed));
  await recovers("permission_read_fails", () => provider.failDatabase.add("sms_send_permission_facts"), () => provider.failDatabase.clear(), "permission_read_failed");
  await recovers("binding_read_fails", () => provider.failDatabase.add("sms_client_consent_version"), () => provider.failDatabase.clear(), "permission_read_failed");
  await recovers("sender_read_fails", () => provider.failDatabase.add("resolve_approved_studio_sms_sender"), () => provider.failDatabase.clear(), "sender_read_failed");
  await recovers("country_read_fails", () => provider.failDatabase.add("studio_payment_jurisdictions"), () => provider.failDatabase.clear(), "sender_read_failed");

  // Twilio refuses one person's text; everyone else's goes.
  const refused = person("agreed_on_new").phone;
  provider.answer.set(refused, () => new Response(JSON.stringify({ code: 20429, message: "Too many requests" }), { status: 429 }));
  const kind = TWO_HOUR_TEXTS ? "2h" : "24h";
  await book(w, person("agreed_on_new").id, kind);
  await book(w, person("agreed").id, kind);
  const busy = await runReminders();
  provider.answer.clear();
  const next = await runReminders();
  found.twilio_busy = { during: tally(kind, busy.texts), next_run: tally(kind, next.texts) };
  expect(found.twilio_busy).toEqual({ during: { agreed: 1 }, next_run: { agreed_on_new: 1 } });

  // A delivery report that arrives out of order never undoes a later one.
  const t = busy.texts[0]!;
  await report(t.callback!, t.sid, "delivered");
  await report(t.callback!, t.sid, "sent");
  const ledger = (await adminQuery("select status from public.sms_outbound_messages where provider_message_sid = $1", [t.sid])).rows[0]!.status;
  found.late_report = ledger;
  expect(ledger).toBe("delivered");

  // Another studio: not listed, paused, and full of its own trouble.
  const theirs = await addClient(w, { consented: true, studio: w.other });
  await adminQuery("select public.set_studio_sms_pause($1, true, 'rehearsal', 'rehearsal: another studio is paused')", [w.other.studioId]);
  await book(w, theirs.id, "24h", w.other);
  await book(w, person("agreed").id, "24h");
  const both = await runReminders();
  found.another_studio = { theirs: both.texts.filter((x) => x.to === theirs.phone).length, ours: tally("24h", both.texts) };
  expect(found.another_studio).toEqual({ theirs: 0, ours: { agreed: 1 } });

  // Paused by mistake: nothing is spent, and resuming sends what is still due.
  await recovers("studio_paused", () => spawnPause(true), () => spawnPause(false));
}
function spawnPause(on: boolean, studioId = w.studio.studioId, reason = "rehearsal: paused by mistake") {
  const r = script("sms-studio-pause.mjs", ["--studio", studioId, on ? "--pause" : "--resume", "--actor", "rehearsal", "--reason", reason]);
  expect(r.code, r.err).toBe(0);
}

describe(`texting continuity, stage ${STAGE} (${{ today: "today's application", new: "the new application" }[RELEASE_NOW]})`, () => {
  it("texts exactly the people it should, once each", async () => {
    await stages[STAGE]();
    const twice = await adminQuery(
      `select count(*)::int as n from (select 1 from public.sms_outbound_messages where appointment_id is not null and status not in ('claimed', 'skipped', 'refused')
        group by appointment_id, purpose having count(*) > 1) x`,
    );
    found.texted_twice_for_one_appointment = twice.rows[0]!.n;
    expect(found.texted_twice_for_one_appointment).toBe(0);
    await new Promise((done) => setTimeout(done, 1000)); // an alert is written after the send returns
    const raised = await adminQuery("select event, count(*)::int as n from public.ops_alerts where created_at >= $1 group by 1", [w.times[`${STAGE} start`]]);
    found.alerts = Object.fromEntries(raised.rows.map((r) => [String(r.event), r.n]));
    expect(found.alerts).toEqual(EXPECTED_ALERTS[STAGE]);
  });
});
