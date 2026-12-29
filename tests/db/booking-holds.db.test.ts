import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { Client } from "pg";
import { createHash, randomUUID } from "node:crypto";
import { adminQuery, adminTx, closePool, resolveLocalDbUrl } from "./helpers/harness";
import { dropSynthStudio, seedSynthStudioB, type SynthStudio } from "./helpers/synth-fleet";
import { buildConsentTemplateSnapshot } from "@/lib/consent/template-snapshot";

let B: SynthStudio;
let serviceId: string;
let otherClient: string;
const hash64 = () => (randomUUID() + randomUUID()).replace(/-/g, "");
const sha = (raw: string) => createHash("sha256").update(raw).digest("hex");

function startsAt(daysAhead: number, hour: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + daysAhead);
  d.setUTCHours(hour, 0, 0, 0);
  return d.toISOString();
}
async function conn(): Promise<Client> {
  const c = new Client({ connectionString: resolveLocalDbUrl() });
  await c.connect();
  return c;
}
async function waitUntilBlocked(pid: number, timeoutMs = 8000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const r = await adminQuery(`select wait_event_type from pg_stat_activity where pid = $1`, [pid]);
    if (r.rows[0]?.wait_event_type === "Lock") return true;
    await new Promise((res) => setTimeout(res, 100));
  }
  return false;
}
type Hold = { result: string; hold_id: string | null; expires_at: string | null };
const hold = (clientId: string, start: string, q: (t: string, p: unknown[]) => Promise<{ rows: Hold[] }> = adminQuery as never) =>
  q(`select * from public.create_public_booking_hold($1,$2,$3,$4::timestamptz,null)`, [B.studioId, clientId, serviceId, start]).then((r) => r.rows[0]!);
const confirm = (holdId: string, clientId: string) =>
  adminQuery(`select * from public.confirm_public_booking_hold($1,$2,$3,null,null)`, [holdId, clientId, hash64()]).then((r) => r.rows[0] as { result: string; appointment_id: string | null });

async function setAdmissionMode(mode: "open" | "closed" | "waitlist") {
  await adminTx(async (q) => {
    await q("select set_config('hone.admission_mode_studio_id', $1, true)", [B.studioId]);
    await q(`update public.studios set new_client_admission_mode = $2, new_client_admission_mode_set_at = now() where id = $1`, [B.studioId, mode]);
  });
}

beforeEach(async () => {
  B = await seedSynthStudioB();
  await adminQuery(
    `update public.studios set timezone='UTC', buffer_minutes=0, public_booking_horizon_months=3, booking_steps_v6_enabled=true where id=$1`,
    [B.studioId],
  );
  await setAdmissionMode("open");
  serviceId = (await adminQuery(
    `insert into public.services (id, studio_id, name, default_duration_minutes, price_cents, active) values ($1,$2,'Consult',60,0,true) returning id`,
    [randomUUID(), B.studioId],
  )).rows[0].id as string;
  await adminQuery(
    `insert into public.studio_availability_default (id, studio_id, practitioner_id, day_of_week, is_open, open_time, close_time)
     select gen_random_uuid(), $1, null, g, true, '09:00', '17:00' from generate_series(0,6) g`,
    [B.studioId],
  );
  otherClient = (await adminQuery(`insert into public.clients (studio_id, name, email) values ($1,'Synthetic Other', $2) returning id`, [B.studioId, `other-${randomUUID().slice(0, 8)}@example.test`])).rows[0].id as string;
  await submitIntake(B.clientId);
  await submitIntake(otherClient);
});
const submitIntake = (clientId: string, responses: Record<string, unknown> = {}) =>
  adminQuery(`insert into public.client_intake_forms (studio_id, client_id, status, submitted_at, responses) values ($1,$2,'submitted', now(), $3)`, [
    B.studioId, clientId, JSON.stringify(responses),
  ]);

afterEach(async () => {
  if (B) await adminQuery(`delete from public.client_clinical_notes where studio_id = $1`, [B.studioId]);
  if (B) await dropSynthStudio(B);
});
afterAll(closePool);

describe("first-visit choices are committed with the held booking", () => {
  const phone = "+14165550142";
  const bookWithChoices = (holdId: string, smsPhone: string | null, marketing: boolean, referral: string | null) =>
    adminQuery(`select * from public.confirm_public_booking_hold($1,$2,$3,null,$4,$5,$6)`,
      [holdId, B.clientId, hash64(), referral, smsPhone, marketing]);

  it.each([
    { sms: true, marketing: false, referral: "instagram" },
    { sms: false, marketing: true, referral: null },
  ])("keeps SMS, marketing and referral independent ($sms / $marketing / $referral)", async ({ sms, marketing, referral }) => {
    await adminQuery(`update public.clients set awaiting_first_booking = true, phone = $2 where id = $1`, [B.clientId, phone]);
    const held = await hold(B.clientId, startsAt(2, 12));
    const { rows: [booked] } = await bookWithChoices(held.hold_id!, sms ? phone : null, marketing, referral);
    expect(booked.result).toBe("created");
    const readChoices = await adminQuery(
      `select c.sms_consent_at is not null as sms, c.awaiting_first_booking, a.referral_source,
              b.marketing_analytics_consent as marketing, b.consent_source
         from public.appointments a join public.clients c on c.id = a.client_id
         join public.booking_tracking_consents b on b.appointment_id = a.id and b.client_id = c.id
        where a.id = $1 and a.studio_id = $2`, [booked.appointment_id, B.studioId],
    );
    expect(readChoices.rows).toEqual([{ sms, awaiting_first_booking: false, referral_source: referral, marketing, consent_source: "portal" }]);
    const { rows: [retried] } = await bookWithChoices(held.hold_id!, phone, !marketing, "google");
    expect(retried.result).toBe("hold_consumed");
    const { rows } = await adminQuery(`select marketing_analytics_consent from public.booking_tracking_consents where appointment_id = $1`, [booked.appointment_id]);
    expect(rows).toEqual([{ marketing_analytics_consent: marketing }]);
  });

  it("does not apply forged choices for a returning client", async () => {
    await adminQuery(`update public.clients set phone = $2, sms_opted_out_at = now() where id = $1`, [B.clientId, phone]);
    const held = await hold(B.clientId, startsAt(2, 12));
    const { rows: [booked] } = await bookWithChoices(held.hold_id!, phone, true, "instagram");
    expect(booked.result).toBe("created");
    const { rows } = await adminQuery(
      `select c.sms_consent_at, c.sms_opted_out_at is not null as stopped, a.referral_source,
              exists (select 1 from public.booking_tracking_consents b where b.appointment_id = a.id) as tracked
         from public.appointments a join public.clients c on c.id = a.client_id where a.id = $1`,
      [booked.appointment_id],
    );
    expect(rows).toEqual([{ sms_consent_at: null, stopped: true, referral_source: null, tracked: false }]);
  });
});

describe("0470 privileges", () => {
  it("only the service role may run the commands, and nobody but it reads holds or writes sign-up links", async () => {
    const fns = [
      "public.consume_portal_signup_link(text)",
      "public.create_public_booking_hold(uuid,uuid,uuid,timestamptz,uuid)",
      "public.release_public_booking_hold(uuid,uuid)",
      "public.confirm_public_booking_hold(uuid,uuid,text,text,text,text,boolean)",
      "public.portal_signup_retention_references()",
      "public.unbooked_portal_signups_eligible_for_purge(integer,integer)",
    ];
    for (const fn of fns) {
      const { rows } = await adminQuery(
        `select has_function_privilege('public', $1, 'execute') p, has_function_privilege('anon', $1, 'execute') a,
                has_function_privilege('authenticated', $1, 'execute') u, has_function_privilege('service_role', $1, 'execute') s`,
        [fn],
      );
      expect(rows[0], fn).toEqual({ p: false, a: false, u: false, s: true });
    }
    const inner = await adminQuery(
      `select has_function_privilege('anon', $1, 'execute') a, has_function_privilege('authenticated', $1, 'execute') u, has_function_privilege('service_role', $1, 'execute') s`,
      ["public.client_booking_steps_pending(uuid,uuid)"],
    );
    expect(inner.rows[0], "the step check runs only inside the confirm command").toEqual({ a: false, u: false, s: false });
    const { rows } = await adminQuery(`select
      has_table_privilege('anon','public.public_booking_holds','select') ah,
      has_table_privilege('authenticated','public.public_booking_holds','select') uh,
      has_table_privilege('service_role','public.public_booking_holds','select') sh,
      has_table_privilege('service_role','public.public_booking_holds','insert') shi,
      has_table_privilege('authenticated','public.client_portal_signup_links','select') ul,
      has_table_privilege('service_role','public.client_portal_signup_links','select') sl,
      has_table_privilege('service_role','public.client_portal_signup_links','insert') sli`);
    expect(rows[0]).toEqual({ ah: false, uh: false, sh: true, shi: false, ul: false, sl: false, sli: true });
  });
});

describe("holds", () => {
  it("serialises two clients reaching for the same time: the second waits, then is told the time is held", async () => {
    const start = startsAt(5, 10);
    const A = await conn();
    const C = await conn();
    try {
      const cPid = (await C.query<{ pid: number }>(`select pg_backend_pid() pid`)).rows[0]!.pid;
      await A.query("begin");
      const a = await hold(B.clientId, start, (t, p) => A.query(t, p) as never);
      const second = hold(otherClient, start, (t, p) => C.query(t, p) as never);
      expect(await waitUntilBlocked(cPid)).toBe(true);
      await A.query("commit");
      expect(a.result).toBe("created");
      expect((await second).result).toBe("slot_held");
    } finally {
      await A.query("rollback").catch(() => undefined);
      await A.end();
      await C.end();
    }
  }, 40_000);

  it("seed 6401 returns the same hold and never revives one replaced by a later choice", async () => {
    const key = randomUUID();
    const reserve = (time: string, id = key) => adminQuery(
      "select * from public.hold_portal_slot_once($1,$2,$3,$4,$5)", [B.studioId, B.clientId, serviceId, time, id],
    ).then(r => r.rows[0]);
    const start = startsAt(5, 10);
    const [a,b] = await Promise.all([reserve(start), reserve(start)]);
    expect(a.result).toBe("created");
    expect(b).toEqual(a);
    await expect(reserve(startsAt(5, 12))).rejects.toMatchObject({ code: "HN409" });
    const next = await reserve(startsAt(5, 12), randomUUID());
    expect(next.result).toBe("created");
    expect((await reserve(start)).result).toBe("slot_held");
    const rows = await adminQuery("select id from public.public_booking_holds where client_id=$1 and released_at is null and consumed_at is null", [B.clientId]);
    expect(rows.rows).toEqual([{ id: next.hold_id }]);
  });

  it("keeps one open hold per client, releases on request, and lets others take an expired hold's time", async () => {
    const first = await hold(B.clientId, startsAt(5, 10));
    const second = await hold(B.clientId, startsAt(5, 12));
    expect(second.result).toBe("created");
    const open = await adminQuery(`select id from public.public_booking_holds where client_id=$1 and released_at is null and consumed_at is null`, [B.clientId]);
    expect(open.rows.map((r) => r.id)).toEqual([second.hold_id]);
    expect((await hold(otherClient, startsAt(5, 10))).result).toBe("created");

    expect((await adminQuery(`select public.release_public_booking_hold($1,$2) ok`, [second.hold_id, otherClient])).rows[0].ok).toBe(false);
    expect((await adminQuery(`select public.release_public_booking_hold($1,$2) ok`, [second.hold_id, B.clientId])).rows[0].ok).toBe(true);
    expect(first.result).toBe("created");

    const t = startsAt(6, 9);
    const mine = await hold(B.clientId, t);
    await adminQuery(`update public.public_booking_holds set expires_at = now() - interval '1 second' where id=$1`, [mine.hold_id]);
    expect((await hold(otherClient, t)).result).toBe("created");
    expect((await confirm(mine.hold_id!, B.clientId)).result).toBe("hold_expired");
  });

  it("confirms through the public command, once, and refuses a slot another writer took meanwhile", async () => {
    const h = await hold(B.clientId, startsAt(5, 10));
    const done = await confirm(h.hold_id!, B.clientId);
    expect(done.result).toBe("created");
    expect((await confirm(h.hold_id!, B.clientId)).result).toBe("hold_consumed");
    const row = await adminQuery(`select appointment_id, consumed_at is not null c from public.public_booking_holds where id=$1`, [h.hold_id]);
    expect(row.rows[0]).toEqual({ appointment_id: done.appointment_id, c: true });

    const t = startsAt(5, 14);
    const h2 = await hold(otherClient, t);
    await adminQuery(`select * from public.create_public_appointment_v2($1,$2,$3,$4::timestamptz,$5,null,null,null)`, [B.studioId, B.clientId, serviceId, t, hash64()]);
    expect((await confirm(h2.hold_id!, otherClient)).result).toBe("time_unavailable");
    const released = await adminQuery(`select released_at is not null r, consumed_at is null c from public.public_booking_holds where id=$1`, [h2.hold_id]);
    expect(released.rows[0]).toEqual({ r: true, c: true });
  });

  it("holds \"Any available\" through an eligible practitioner when the sole owner is not on the service", async () => {
    const [, p1, p2] = B.practitioners;
    await adminQuery(`update public.studios set practitioner_capacity_enabled=true, practitioner_capacity_booking_enabled=true where id=$1`, [B.studioId]);
    // Constraint: new services default to every active practitioner (0134); take the owner off this one.
    await adminQuery(`delete from public.service_practitioners where service_id=$1 and practitioner_id=$2`, [serviceId, B.practitionerId]);
    const pinned = await adminQuery(`select practitioner_id from public.service_practitioners where service_id=$1`, [serviceId]);
    expect(pinned.rows.map((r) => r.practitioner_id).sort()).toEqual([p1!.practitionerId, p2!.practitionerId].sort());
    const h = await hold(B.clientId, startsAt(5, 10));
    expect(h.result).toBe("created");
    const held = await adminQuery(`select practitioner_id from public.public_booking_holds where id=$1`, [h.hold_id]);
    expect(held.rows).toEqual([{ practitioner_id: null }]);
    const done = await confirm(h.hold_id!, B.clientId);
    expect(done.result).toBe("created");
    const appt = await adminQuery(`select practitioner_id from public.appointments where id=$1`, [done.appointment_id]);
    expect([p1!.practitionerId, p2!.practitionerId]).toContain(appt.rows[0].practitioner_id);

    await adminQuery(`update public.practitioners set active=false where id = any($1::uuid[])`, [[p1!.practitionerId, p2!.practitionerId]]);
    expect((await hold(otherClient, startsAt(5, 14))).result).toBe("no_practitioner_available");
  });

  it("accepts an \"Any available\" hold per practitioner only while capacity booking is on", async () => {
    await adminQuery(`update public.studios set practitioner_capacity_enabled=true, practitioner_capacity_booking_enabled=true where id=$1`, [B.studioId]);
    const t = startsAt(5, 10);
    const first = await hold(B.clientId, t);
    expect((await confirm(first.hold_id!, B.clientId)).result).toBe("created");
    const another = await hold(otherClient, t);
    expect(another.result).toBe("created");
    expect((await adminQuery(`select public.release_public_booking_hold($1,$2) ok`, [another.hold_id, otherClient])).rows[0].ok).toBe(true);

    // Constraint: with booking off the hold is studio-wide, so one booked practitioner fills the time.
    await adminQuery(`update public.studios set practitioner_capacity_booking_enabled=false where id=$1`, [B.studioId]);
    expect(["time_unavailable", "not_a_public_slot"]).toContain((await hold(otherClient, t)).result);
  });

  it.each(["closed", "waitlist"] as const)("re-checks first-visit admission when the studio switches to %s after placing a hold", async (mode) => {
    await adminQuery(`update public.clients set awaiting_first_booking = true where id = $1`, [B.clientId]);
    const first = await hold(B.clientId, startsAt(5, 10));
    const returning = await hold(otherClient, startsAt(5, 14));
    expect(first.result).toBe("created");
    expect(returning.result).toBe("created");

    await setAdmissionMode(mode);
    expect(await confirm(first.hold_id!, B.clientId)).toMatchObject({
      result: "new_client_admission_refused",
      appointment_id: null,
    });
    const row = await adminQuery(
      `select consumed_at, released_at, appointment_id from public.public_booking_holds where id = $1`,
      [first.hold_id],
    );
    expect(row.rows).toEqual([{ consumed_at: null, released_at: null, appointment_id: null }]);
    const firstVisits = await adminQuery(
      `select id from public.appointments where studio_id = $1 and client_id = $2`,
      [B.studioId, B.clientId],
    );
    expect(firstVisits.rows).toEqual([]);
    expect((await confirm(returning.hold_id!, otherClient)).result).toBe("created");

    await setAdmissionMode("open");
    expect((await confirm(first.hold_id!, B.clientId)).result).toBe("created");
    expect((await confirm(first.hold_id!, B.clientId)).result).toBe("hold_consumed");
  });

  it("re-checks the required steps inside the confirm command: no intake, or a consent that went live, keeps the hold open and books nothing", async () => {
    const fresh = (await adminQuery(`insert into public.clients (studio_id, name) values ($1,'Synthetic Fresh') returning id`, [B.studioId])).rows[0].id as string;
    const h = await hold(fresh, startsAt(7, 10));
    expect((await confirm(h.hold_id!, fresh)).result).toBe("steps_pending");
    const open = await adminQuery(`select released_at is null and consumed_at is null as open from public.public_booking_holds where id = $1`, [h.hold_id]);
    expect(open.rows[0].open).toBe(true);

    await submitIntake(fresh);
    const tpl = { title: "Treatment consent", body: "Synthetic consent body.", version: 3 };
    const templateId = (await adminQuery(
      `insert into public.consent_form_templates (studio_id, title, body, form_type, version, status, is_live) values ($1,$2,$3,'treatment_consent',$4,'active',true) returning id`,
      [B.studioId, tpl.title, tpl.body, tpl.version],
    )).rows[0].id as string;
    await adminQuery(`insert into public.consent_form_templates (studio_id, title, body, form_type, version, status, is_live) values ($1,'Card','Card body','card_authorization',1,'active',true)`, [B.studioId]);
    expect((await confirm(h.hold_id!, fresh)).result, "a live consent with no signature blocks").toBe("steps_pending");

    const hash = buildConsentTemplateSnapshot(tpl).templateHash;
    await adminQuery(
      `insert into public.client_consent_signatures (studio_id, client_id, template_id, template_version, signature_name, template_title_snapshot, template_body_snapshot, template_hash)
       values ($1,$2,$3,$4,'Synthetic Fresh',$5,$6,$7)`,
      [B.studioId, fresh, templateId, tpl.version, tpl.title, tpl.body, hash],
    );
    expect((await adminQuery(`select public.client_booking_steps_pending($1,$2) p`, [B.studioId, fresh])).rows[0].p, "the SQL hash matches the app's template hash").toBeNull();
    expect((await confirm(h.hold_id!, fresh)).result).toBe("created");
  });

  it("accepts a consent accepted inside the latest submitted intake, and refuses one accepted at an older text", async () => {
    const tpl = { title: "Intake consent", body: "Synthetic intake consent.", version: 1 };
    const templateId = (await adminQuery(
      `insert into public.consent_form_templates (studio_id, title, body, form_type, version, status, is_live) values ($1,$2,$3,'treatment_consent',$4,'active',true) returning id`,
      [B.studioId, tpl.title, tpl.body, tpl.version],
    )).rows[0].id as string;
    const pending = async (id: string) => (await adminQuery(`select public.client_booking_steps_pending($1,$2) p`, [B.studioId, id])).rows[0].p;
    const make = async (hash: string) => {
      const id = (await adminQuery(`insert into public.clients (studio_id, name) values ($1,'Synthetic Intake') returning id`, [B.studioId])).rows[0].id as string;
      await submitIntake(id, { intake_consent_responses: { version: 1, forms: [{ template_id: templateId, template_hash: hash, response: "accepted" }] } });
      return id;
    };
    expect(await pending(await make(buildConsentTemplateSnapshot(tpl).templateHash))).toBeNull();
    expect(await pending(await make(buildConsentTemplateSnapshot({ ...tpl, version: 0 }).templateHash))).toBe("consents");
  });

  it("refuses when the studio has not turned the steps on, and refuses a first-visit client while new clients are closed", async () => {
    await adminQuery(`update public.studios set booking_steps_v6_enabled=false where id=$1`, [B.studioId]);
    expect((await hold(B.clientId, startsAt(5, 10))).result).toBe("not_enabled");
    await adminQuery(`update public.studios set booking_steps_v6_enabled=true where id=$1`, [B.studioId]);
    await setAdmissionMode("closed");
    await adminQuery(`update public.clients set awaiting_first_booking=true where id=$1`, [otherClient]);
    expect((await hold(otherClient, startsAt(5, 10))).result).toBe("new_client_admission_refused");
    expect((await hold(B.clientId, startsAt(5, 10))).result).toBe("created");
  });
});

describe("sign-up links", () => {
  const link = async (email: string, over: Record<string, unknown> = {}) => {
    const raw = randomUUID();
    await adminQuery(
      `insert into public.client_portal_signup_links (studio_id, token_hash, email_normalized, full_name, phone, expires_at)
       values ($1,$2,$3,'Synthetic Signup','4165550101', coalesce($4::timestamptz, now() + interval '1 hour'))`,
      [B.studioId, sha(raw), email, (over.expires_at as string | undefined) ?? null],
    );
    return sha(raw);
  };
  const consume = (h: string) => adminQuery(`select * from public.consume_portal_signup_link($1)`, [h]).then((r) => r.rows[0] as { result: string; client_id: string | null });

  it("creates a first-visit client once, signs an existing client in, and refuses reuse or expiry", async () => {
    const email = `new-${randomUUID().slice(0, 8)}@example.test`;
    const h = await link(email);
    const made = await consume(h);
    expect(made.result).toBe("created");
    const c = await adminQuery(`select awaiting_first_booking, normalized_email from public.clients where id=$1`, [made.client_id]);
    expect(c.rows[0]).toEqual({ awaiting_first_booking: true, normalized_email: email });
    expect((await consume(h)).result).toBe("consumed");

    const again = await consume(await link(email));
    expect(again).toMatchObject({ result: "existing", client_id: made.client_id });
    expect((await consume(await link(`late-${randomUUID().slice(0, 8)}@example.test`, { expires_at: new Date(Date.now() - 1000).toISOString() }))).result).toBe("expired");
    expect((await consume(sha("never-issued"))).result).toBe("invalid");

    const h2 = await hold(made.client_id!, startsAt(5, 10));
    await submitIntake(made.client_id!);
    expect((await confirm(h2.hold_id!, made.client_id!)).result).toBe("created");
    const after = await adminQuery(`select awaiting_first_booking from public.clients where id=$1`, [made.client_id]);
    expect(after.rows[0].awaiting_first_booking).toBe(false);
  });

  it("creates no client while new clients are closed", async () => {
    await setAdmissionMode("closed");
    const email = `closed-${randomUUID().slice(0, 8)}@example.test`;
    expect((await consume(await link(email))).result).toBe("admission_refused");
    expect((await adminQuery(`select count(*)::int n from public.clients where studio_id=$1 and normalized_email=$2`, [B.studioId, email])).rows[0].n).toBe(0);
  });
});

describe("retention eligibility (deletion disabled)", () => {
  const signup = async (label: string, ageDays = 40) =>
    (await adminQuery(
      `insert into public.clients (studio_id, name, email, awaiting_first_booking, created_at)
       values ($1, $2, $3, true, now() - make_interval(days => $4)) returning id`,
      [B.studioId, `Synthetic ${label}`, `${label}-${randomUUID().slice(0, 8)}@example.test`, ageDays],
    )).rows[0].id as string;
  const eligible = async () =>
    (await adminQuery(`select client_id from public.unbooked_portal_signups_eligible_for_purge(30, 500) where studio_id = $1`, [B.studioId])).rows.map((r) => r.client_id as string);

  it("lists only old, untouched first-visit sign-ups, deletes nothing, and refuses a period under a day", async () => {
    const bare = await signup("bare");
    const recent = await signup("recent", 3);
    await adminQuery(`update public.clients set awaiting_first_booking = false where id = $1`, [B.clientId]);
    await expect(adminQuery(`select * from public.unbooked_portal_signups_eligible_for_purge(0, 10)`)).rejects.toMatchObject({ code: "22023" });
    expect(await eligible()).toEqual([bare]);
    expect(recent).toBeTruthy();
    const still = await adminQuery(`select count(*)::int n from public.clients where id = $1`, [bare]);
    expect(still.rows[0].n, "eligibility never deletes").toBe(1);
  });

  it("excludes a sign-up with an appointment in any status, an intake in any status, a message or a clinical note", async () => {
    const cases: Record<string, (id: string) => Promise<unknown>> = {
      cancelled_appointment: (id) => adminQuery(
        `insert into public.appointments (studio_id, client_id, service_id, starts_at, ends_at, duration_minutes, status)
         values ($1,$2,$3, now() - interval '35 days', now() - interval '35 days' + interval '1 hour', 60, 'cancelled')`, [B.studioId, id, serviceId]),
      in_progress_intake: (id) => adminQuery(`insert into public.client_intake_forms (studio_id, client_id) values ($1,$2)`, [B.studioId, id]),
      message: (id) => adminQuery(
        `insert into public.client_portal_messages (studio_id, client_id, created_by_practitioner_id, subject, body) values ($1,$2,$3,'Synthetic','Synthetic body')`,
        [B.studioId, id, B.practitionerId]),
      clinical_note: (id) => adminQuery(
        `insert into public.client_clinical_notes (studio_id, client_id, practitioner_id, kind, body) values ($1,$2,$3,'consultation','Synthetic note')`,
        [B.studioId, id, B.practitionerId]),
    };
    const ids: Record<string, string> = {};
    for (const [label, add] of Object.entries(cases)) {
      ids[label] = await signup(label.replace(/_/g, "-"));
      expect(await eligible(), `${label} is eligible before the row`).toContain(ids[label]);
      await add(ids[label]);
      await adminQuery(`update public.clients set awaiting_first_booking = true where id = $1`, [ids[label]]);
    }
    const left = await eligible();
    for (const [label, id] of Object.entries(ids)) expect(left, label).not.toContain(id);
  });

  it("keeps a sign-up eligible when its only rows are portal sign-in history", async () => {
    const signedIn = await signup("signed-in");
    for (const event of ["portal_login_requested", "portal_link_sent", "portal_magic_link_consumed", "portal_session_seen"]) {
      await adminQuery(
        `insert into public.client_portal_access_events (studio_id, client_id, event_type, created_at) values ($1,$2,$3, now() - interval '35 days')`,
        [B.studioId, signedIn, event],
      );
    }
    expect(await eligible()).toContain(signedIn);
    const kept = await adminQuery(`select count(*)::int n from public.client_portal_access_events where client_id = $1`, [signedIn]);
    expect(kept.rows[0].n, "eligibility never deletes sign-in history").toBe(4);
  });

  it("excludes a sign-up with an active new-client waitlist entry for the same address, but not a removed one", async () => {
    const active = await signup("waiting");
    const removed = await signup("removed");
    for (const [id, status] of [[active, "waiting"], [removed, "removed"]] as const) {
      const email = (await adminQuery(`select email from public.clients where id = $1`, [id])).rows[0].email;
      await adminQuery(
        `insert into public.new_client_waitlist_entries (studio_id, name, email, status, removed_at, removed_by_practitioner_id)
         values ($1,'Synthetic',$2,$3, case when $3 = 'removed' then now() end, case when $3 = 'removed' then $4::uuid end)`,
        [B.studioId, email, status, B.practitionerId],
      );
    }
    const left = await eligible();
    expect(left).not.toContain(active);
    expect(left).toContain(removed);
  });

  it("treats every table that references a client as a retention reason, except the five that hold nothing to keep", async () => {
    const refs = (await adminQuery(`select table_name from public.portal_signup_retention_references()`)).rows.map((r) => (r.table_name as string).replace(/^public\./, ""));
    for (const must of [
      "appointments", "client_clinical_notes", "client_personal_notes", "client_note_drafts", "sessions", "treatment_plans",
      "appointment_payments", "client_payment_methods", "payment_consents", "payment_charge_attempts",
      "client_consent_signatures", "client_intake_forms", "booking_tracking_consents", "appointment_policy_acknowledgements",
      "client_portal_messages", "client_portal_message_replies", "client_identity_audit",
      "new_client_waitlist_entries", "photos", "treatment_images",
    ]) expect(refs, must).toContain(must);
    for (const free of ["client_portal_sessions", "client_portal_magic_links", "client_portal_access_events", "public_booking_holds", "client_reminder_preferences"]) {
      expect(refs, free).not.toContain(free);
    }
    const fks = (await adminQuery(
      `select distinct conrelid::regclass::text t from pg_constraint where contype = 'f' and confrelid = 'public.clients'::regclass`,
    )).rows.map((r) => (r.t as string).replace(/^public\./, ""));
    const allowed = new Set(["clients", "client_portal_sessions", "client_portal_magic_links", "client_portal_access_events", "public_booking_holds", "client_reminder_preferences"]);
    expect(fks.filter((t) => !allowed.has(t) && !refs.includes(t))).toEqual([]);
  });
});
