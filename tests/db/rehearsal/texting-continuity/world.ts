import { createHmac, randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { adminQuery, adminTx, seedStudio, type SeededStudio } from "../../helpers/harness";
import { givePlan } from "../../helpers/shared-texting";
import { TWO_HOUR_TEXTS, type Person, type WaitlistPerson } from "./expected";

export const SHARED_NUMBER = "+16045550100";
export const AUTH_TOKEN = "rehearsal-token";
export const CA_ACCOUNT = `AC${"0".repeat(32)}`;
// Hone's commercial account, and the subaccount of the one US studio in it, each with a key of its own.
export const US_ACCOUNT = `AC${"2".repeat(32)}`;
export const US_ACCOUNT_KEY = "b".repeat(32);
export const US_SUBACCOUNT = `AC${"4".repeat(32)}`;
const US_SUBACCOUNT_KEY = "c".repeat(32);
export const US_NUMBER = "+18445550190";
const US_SERVICE = `MG${"2".repeat(32)}`;
export const ORIGIN = "https://rehearsal.invalid";
const DIR = process.env.REHEARSAL_OUT ?? "";
if (!path.isAbsolute(DIR)) throw new Error("REHEARSAL_OUT must be the absolute path of an evidence folder");

export type Entry = { id: string; phone: string };
export type World = {
  studio: SeededStudio;
  other: SeededStudio;
  serviceId: string;
  timezone: string;
  people: Partial<Record<Person, { id: string; phone: string; email: string | null }>>;
  waitlist: Record<WaitlistPerson, Entry>;
  texts?: Record<string, string>;
  textsWithIntake?: Record<string, string>;
  times: Record<string, string>;
  us?: SeededStudio;
  before?: Record<string, unknown>;
  received?: Received[];
  phone_keys?: string;
};
// What Twilio's own log keeps of the texts clients sent.
export type Received = { account: string; sid: string; from: string; to?: string | null; body: string };

const file = (name: string) => path.join(DIR, name);
export const saveWorld = (w: World) => writeFileSync(file("world.json"), JSON.stringify(w, null, 1));
export const loadWorld = (): World | null => (existsSync(file("world.json")) ? (JSON.parse(readFileSync(file("world.json"), "utf8")) as World) : null);
export const saveResult = (stage: string, result: unknown) => writeFileSync(file(`${stage}.json`), `${JSON.stringify(result, null, 1)}\n`);

// A zone where it is about noon, so a reminder is due now whatever the hour of the run.
export function zoneAtNoon(now = new Date()): string {
  const offset = 12 - now.getUTCHours();
  return offset === 0 ? "Etc/GMT" : `Etc/GMT${offset > 0 ? "-" : "+"}${Math.abs(offset)}`;
}
export const zoneAtNight = (now = new Date()): string => {
  const offset = ((3 - now.getUTCHours() + 36) % 24) - 12;
  return offset === 0 ? "Etc/GMT" : `Etc/GMT${offset > 0 ? "-" : "+"}${Math.abs(offset)}`;
};

let nextLine = 101;
const phone = (area = "604") => `+1${area}555${String(nextLine++).padStart(4, "0")}`;
export const reservePhones = (w: World) => {
  const used = [...Object.values(w.people), ...Object.values(w.waitlist)].map((p) => Number(p.phone.slice(-4)));
  nextLine = Math.max(nextLine, ...used.map((n) => n + 1));
};

export async function addClient(w: Pick<World, "studio">, opts: { consented: boolean; email?: boolean; area?: string; studio?: SeededStudio }) {
  const id = randomUUID();
  const number = phone(opts.area);
  const email = opts.email === false ? null : `rehearsal-${id.slice(0, 8)}@harness.local`;
  await adminQuery(
    `insert into public.clients (id, studio_id, name, email, phone, sms_consent_at, sms_consent_source)
     values ($1, $2, 'Rehearsal Client', $3, $4, case when $5 then now() - interval '30 days' end, case when $5 then 'public_booking' end)`,
    [id, (opts.studio ?? w.studio).studioId, email, number, opts.consented],
  );
  return { id, phone: number, email };
}

export async function changePhone(clientId: string, area?: string): Promise<string> {
  const number = phone(area);
  await adminQuery("update public.clients set phone = $2 where id = $1", [clientId, number]);
  return number;
}

async function openStudio(label: string, name: string, timezone: string, country: "CA" | "US" = "CA"): Promise<SeededStudio> {
  const s = await seedStudio(label, { verifiedPaymentJurisdiction: country === "CA" });
  if (country === "US") {
    await adminQuery("select * from public.set_studio_payment_jurisdiction($1, 'US', 'usd', 'rehearsal', 'Rehearsal: a US studio', false, $2)", [s.studioId, `rehearsal:${s.studioId}`]);
  }
  await adminQuery(
    `update public.studios set name = $2, slug = $3, timezone = $4, buffer_minutes = 0, practitioner_capacity_enabled = true, practitioner_capacity_booking_enabled = true,
            send_confirmation_sms = true, send_24h_sms_reminders = true, send_2h_sms_reminders = $5, send_waitlist_invitation_sms = true,
            send_24h_reminders = true, send_2h_reminders = true, booking_steps_v6_enabled = false
      where id = $1`,
    [s.studioId, name, `rehearsal-${s.studioId.slice(0, 8)}`, timezone, TWO_HOUR_TEXTS],
  );
  return s;
}

// A US studio with a plan, its own subaccount and its own toll-free number that Twilio has approved.
// The database writes a number's owner only at a real purchase, so the finished row is written with its guards off.
export async function openUsStudio(w: World): Promise<SeededStudio> {
  const s = await openStudio("continuity-us", "Birch Street Studio", w.timezone, "US");
  await givePlan(s);
  const lease = randomUUID();
  const begun = await adminQuery("select result from public.begin_studio_twilio_account($1, $2)", [s.studioId, lease]);
  const saved = await adminQuery("select public.save_studio_twilio_account($1, $2, $3) as r", [s.studioId, lease, US_SUBACCOUNT]);
  if (begun.rows[0]!.result !== "make" || saved.rows[0]!.r !== "saved") throw new Error(`no subaccount: ${JSON.stringify([begun.rows, saved.rows])}`);
  const sender = await adminTx(async (q) => {
    await q("set local session_replication_role = replica");
    return q(
      `insert into public.studio_sms_senders
       (studio_id, provider, status, country, claimed_phone_number, phone_number, phone_number_sid, messaging_service_sid,
        provisioning_claim_key, provisioning_claim_at, provisioning_claim_by_practitioner_id, provisioning_lease_generation, provisioned_at, last_test_ok_at,
        account_owner, account_sid, account_country)
     values ($1, 'twilio', 'active', 'US', $2, $2, $3, $4, $5, now(), $6, 1, now(), now(), 'hone', $7, 'US') returning id`,
      [s.studioId, US_NUMBER, `PN${"2".repeat(32)}`, US_SERVICE, `hone-sms-${randomUUID().replace(/-/g, "")}`, s.practitionerId, US_SUBACCOUNT],
    );
  });
  await adminQuery("insert into public.studio_sms_sender_registrations (studio_id, sender_id, phone_number, kind, status) values ($1, $2, $3, 'toll_free_verification', 'approved')", [s.studioId, sender.rows[0]!.id, US_NUMBER]);
  return s;
}

export async function seedWorld(): Promise<World> {
  const timezone = zoneAtNoon();
  const studio = await openStudio("continuity", "Cedar Lane Studio", timezone);
  const other = await openStudio("continuity-other", "Maple Hall Studio", timezone);
  const service = await adminQuery(
    `insert into public.services (studio_id, name, modality, default_duration_minutes, price_cents, active)
     values ($1, 'Consultation', 'consultation', 30, 0, true) returning id`,
    [studio.studioId],
  );
  await adminQuery(
    `insert into public.studio_availability_default (studio_id, day_of_week, is_open, open_time, close_time)
     select $1, d, true, '06:00', '22:00' from generate_series(0, 6) d on conflict do nothing`,
    [studio.studioId],
  );
  const w = { studio, other, serviceId: String(service.rows[0]!.id), timezone, people: {}, waitlist: {}, times: {} } as unknown as World;
  w.people.agreed = await addClient(w, { consented: true });
  w.people.agreed_no_email = await addClient(w, { consented: true, email: false });
  w.people.agreed_us_phone = await addClient(w, { consented: true, area: "212" });
  w.people.agreed_then_changed_phone = await addClient(w, { consented: true });
  w.people.agreed_then_changed_phone.phone = await changePhone(w.people.agreed_then_changed_phone.id);
  w.people.no_consent = await addClient(w, { consented: false });
  for (const p of ["stopped", "stopped_then_started", "started_on_new", "stopped_after_the_first_step", "stopped_with_workers_running", "stopped_in_the_gap", "stopped_on_new", "stopped_in_the_rollback", "changed_phone_after_the_apply"] as const) {
    w.people[p] = await addClient(w, { consented: true });
  }
  await setAdmission(w, "waitlist");
  w.waitlist.answered_yes = await joinWaitlist(w, true);
  w.waitlist.answered_no = await joinWaitlist(w, false);
  w.waitlist.recorded_by_studio = await joinWaitlist(w, null);
  const recorded = await adminQuery(
    "select public.record_waitlist_sms_consent_by_practitioner($1, $2, $3, 'waitlist_operational', 'Rehearsal: agreed in person', false, null) as r",
    [studio.studioId, w.waitlist.recorded_by_studio.id, studio.userId],
  );
  if (recorded.rows[0]!.r !== "recorded") throw new Error(`consent not recorded: ${String(recorded.rows[0]!.r)}`);
  const round = await adminQuery("select result from public.open_new_client_waitlist_admission_round($1, $2, 50)", [studio.studioId, studio.userId]);
  if (round.rows[0]!.result !== "opened") throw new Error(`no waitlist round: ${String(round.rows[0]!.result)}`);
  return w;
}

export const setAdmission = (w: World, mode: "open" | "waitlist") =>
  adminTx(async (q) => {
    await q("select set_config('hone.admission_mode_studio_id', $1, true)", [w.studio.studioId]);
    await q("update public.studios set new_client_admission_mode = $2, new_client_admission_mode_set_at = now() where id = $1", [w.studio.studioId, mode]);
  });

async function joinWaitlist(w: World, answer: boolean | null): Promise<Entry> {
  const number = phone();
  const email = `waitlist-${randomUUID().slice(0, 8)}@harness.local`;
  const joined =
    answer === null
      ? await adminQuery("select * from public.join_new_client_waitlist($1, 'Rehearsal Prospect', $2, $3)", [w.studio.studioId, email, number])
      : await adminQuery("select * from public.join_new_client_waitlist_with_sms_answer($1, 'Rehearsal Prospect', $2, $3, false, $4)", [w.studio.studioId, email, number, answer]);
  return { id: String(joined.rows[0]!.entry_id), phone: number };
}

// One text per invitation is a database rule, so every stage issues its own.
export async function inviteAgain(w: World, entry: Entry): Promise<string> {
  const owner = [w.studio.studioId, entry.id, w.studio.userId];
  const live = await adminQuery("select id from public.new_client_waitlist_invitations where entry_id = $1 and released_at is null and expired_at is null and redeemed_at is null and declined_at is null and closed_at is null", [entry.id]);
  if (live.rows.length > 0) {
    await adminQuery("select * from public.release_new_client_waitlist_entry($1, $2, $3)", owner);
    await adminQuery("select * from public.requeue_new_client_waitlist_entry($1, $2, $3)", owner);
  }
  await adminQuery("select public.claim_new_client_waitlist_entry($1, $2, $3)", owner);
  const issued = await adminQuery(
    "select result, invitation_id from public.issue_scoped_new_client_waitlist_invitation($1, $2, $3, $4, current_date, current_date + 13, null, 72)",
    [...owner, w.serviceId],
  );
  if (issued.rows[0]!.result !== "issued") throw new Error(`no invitation: ${String(issued.rows[0]!.result)}`);
  return String(issued.rows[0]!.invitation_id);
}

export type Kind = "confirmation" | "24h" | "2h";
const LEAD_MINUTES: Record<Kind | "in_36_hours", number> = { confirmation: 5 * 24 * 60, "24h": 24 * 60, "2h": 2 * 60, in_36_hours: 36 * 60 };

// Each appointment has its own practitioner, so appointments in the same reminder window never overlap.
export async function book(w: World, clientId: string, kind: Kind | "in_36_hours", studio: SeededStudio = w.studio): Promise<{ id: string; startsAt: Date }> {
  const practitionerId = randomUUID();
  await adminQuery("insert into public.practitioners (id, studio_id, display_name, email, role, active) values ($1, $2, 'Rehearsal Practitioner', $3, 'practitioner', true)", [
    practitionerId,
    studio.studioId,
    `practitioner-${practitionerId.slice(0, 8)}@harness.local`,
  ]);
  const startsAt = new Date(Math.floor((Date.now() + LEAD_MINUTES[kind] * 60_000) / 60_000) * 60_000);
  const endsAt = new Date(startsAt.getTime() + 30 * 60_000);
  const r = await adminQuery(
    `insert into public.appointments (studio_id, client_id, practitioner_id, service_id, starts_at, ends_at, duration_minutes, buffer_minutes_snapshot, blocked_ends_at, status)
     values ($1, $2, $3, $4, $5, $6, 30, 0, $6, 'confirmed') returning id`,
    [studio.studioId, clientId, practitionerId, studio === w.studio ? w.serviceId : null, startsAt.toISOString(), endsAt.toISOString()],
  );
  return { id: String(r.rows[0]!.id), startsAt };
}

export type Text = { account: string; sid: string; to: string; from: string | null; service: string | null; body: string; callback: string | null };
export type Provider = {
  texts: Text[];
  emails: string[];
  take(): { texts: Text[]; emails: string[] };
  answer: Map<string, () => Response>;
  failDatabase: Set<string>;
  usAccountDown: boolean;
  requestsTo: string[];
  received: Received[];
};

export function fakeProviders(supabaseUrl: string): Provider {
  const real = globalThis.fetch;
  const p: Provider = {
    texts: [],
    emails: [],
    answer: new Map(),
    failDatabase: new Set(),
    usAccountDown: false,
    requestsTo: [],
    received: [],
    take() {
      return { texts: p.texts.splice(0), emails: p.emails.splice(0) };
    },
  };
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.origin === new URL(supabaseUrl).origin) {
      if ([...p.failDatabase].some((name) => url.pathname.endsWith(`/${name}`))) {
        return new Response(JSON.stringify({ code: "XX000", message: "rehearsal: read failed", details: null, hint: null }), { status: 500, headers: { "content-type": "application/json" } });
      }
      return real(input, init);
    }
    if (url.hostname === "api.twilio.com") {
      const form = new URLSearchParams(String(init?.body));
      const to = form.get("To") ?? "";
      const account = /\/Accounts\/([^/.]+)/.exec(url.pathname)?.[1] ?? "";
      p.requestsTo.push(account);
      const [user, key] = Buffer.from((new Headers(init?.headers).get("authorization") ?? "").replace(/^Basic /, ""), "base64").toString().split(":");
      // Only Hone's commercial account may read the key of a subaccount; nobody texts with another account's key.
      const itsKey = ({ [CA_ACCOUNT]: AUTH_TOKEN, [US_SUBACCOUNT]: US_SUBACCOUNT_KEY } as Record<string, string>)[account];
      if ((init?.method ?? "GET") === "GET" && url.pathname.endsWith("/Messages.json")) {
        if (user !== account || key !== itsKey) return new Response(JSON.stringify({ code: 20003 }), { status: 401 });
        // Each simulated account has one number. A deliberately missing destination stays missing.
        const receiver = account === CA_ACCOUNT ? SHARED_NUMBER : US_NUMBER;
        const messages = p.received
          .filter((m) => m.account === account && m.from === url.searchParams.get("From"))
          .map(({ sid, body, to = receiver }) => ({ sid, body, to, direction: "inbound", num_media: "0" }));
        return new Response(JSON.stringify({ messages, next_page_uri: null }), { status: 200 });
      }
      if ((init?.method ?? "GET") === "GET") {
        const mayRead = account === US_SUBACCOUNT && user === US_ACCOUNT && key === US_ACCOUNT_KEY;
        return mayRead ? new Response(JSON.stringify({ sid: US_SUBACCOUNT, owner_account_sid: US_ACCOUNT, auth_token: US_SUBACCOUNT_KEY }), { status: 200 }) : new Response(JSON.stringify({ code: 20003 }), { status: 401 });
      }
      if (user !== account || key !== itsKey) return new Response(JSON.stringify({ code: 20003 }), { status: 401 });
      if (account === US_SUBACCOUNT && p.usAccountDown) return new Response("{}", { status: 503 });
      // Twilio sends only from a number and service of the account that asks.
      if ((form.get("From") === US_NUMBER || form.get("MessagingServiceSid") === US_SERVICE) !== (account === US_SUBACCOUNT)) {
        return new Response(JSON.stringify({ code: 21606, message: "not a number of this account" }), { status: 400 });
      }
      const refused = p.answer.get(to);
      if (refused) return refused();
      const sid = `SM${randomUUID().replace(/-/g, "")}`;
      p.texts.push({ account, sid, to, from: form.get("From"), service: form.get("MessagingServiceSid"), body: form.get("Body") ?? "", callback: form.get("StatusCallback") });
      return new Response(JSON.stringify({ sid, status: "queued" }), { status: 201 });
    }
    if (url.hostname === "api.resend.com") {
      const mail = JSON.parse(String(init?.body)) as { to: string | string[] };
      p.emails.push(...[mail.to].flat());
      return new Response(JSON.stringify({ id: randomUUID() }), { status: 200, headers: { "content-type": "application/json" } });
    }
    throw new Error(`rehearsal: a call to ${url.hostname} was refused`);
  };
  return p;
}

export const kindOf = (body: string): Kind | "waitlist" | "other" =>
  body.includes(": confirmed for ") ? "confirmation" : body.startsWith("Reminder from ") ? "24h" : body.startsWith("Today's appointment with ") ? "2h" : body.includes("you're invited to book") ? "waitlist" : "other";

export const wordingOf = (body: string): string =>
  body
    .replace(/https?:\/\/[^\s]+?(?=\.? |\.?$)/g, "<link>")
    .replace(/[A-Z][a-z]+day, [A-Z][a-z]+ \d{1,2}(?:, \d{4})?(?: at \d{1,2}:\d{2} ?[AP]M)?(?: \S+ \([^)]*\))?/gi, "<when>")
    .replace(/\d{1,2}:\d{2} ?[AP]M/gi, "<when>");

export function twilioRequest(pathname: string, params: Record<string, string>): Request {
  const url = `${ORIGIN}${pathname}`;
  const signed = url + Object.keys(params).sort().map((k) => k + params[k]).join("");
  return new Request(url, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": createHmac("sha1", AUTH_TOKEN).update(Buffer.from(signed, "utf8")).digest("base64") },
    body: new URLSearchParams(params).toString(),
  });
}
export const newSid = () => `SM${randomUUID().replace(/-/g, "")}`;
