#!/usr/bin/env node
import { readFileSync } from "node:fs";

export const USAGE = [
  "Compare ONE studio's texting before and after a release (docs/runbooks/sms-p0-activation.md section 6). Read-only. Counts only.",
  "",
  "  node scripts/sms-continuity-check.mjs sql --studio <uuid> --phase before --at <time>   prints the SQL to run",
  "  node scripts/sms-continuity-check.mjs sql --studio <uuid> --phase after  --at <time>   the same --at as before",
  "  node scripts/sms-continuity-check.mjs compare <before.json> <after.json>               exit 1 when texting changed",
  "",
  "'before' runs on the schema without 0409, 'after' on the schema with 0409 to 0576. --at is an ISO 8601 time with a zone, taken once,",
  "so both runs look at the same reminders and the same seven days. Bookings, cancellations and consents after --at do not count.",
].join("\n");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_WITH_ZONE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$/;
const AREA_CODES = JSON.parse(readFileSync(new URL("../lib/sms/ca-us-area-codes.json", import.meta.url), "utf8"));
const codes = (list) => `array['${list.join("','")}']`;

const OPTED_OUT_ROWS = `
  select public.sms_normalized_phone(c.phone) as phone, c.sms_opted_out_at as at, c.sms_opt_out_source = 'twilio_stop' as by_stop
    from public.clients c where c.sms_opted_out_at is not null
  union all
  select public.sms_normalized_phone(w.phone), w.sms_opted_out_at, true
    from public.new_client_waitlist_entries w where w.sms_opted_out_at is not null`;

// Constraint: the rule a send applies: the client row alone before 0409, the ledgers after it (consent-ledger.ts).
const RULES = {
  before: {
    stopped: `b.sms_opted_out_at is not null or exists (select 1 from opted_out o where o.phone = b.phone)`,
    agreed: { confirmations: "true", reminders: "true" },
    unitedStates: "true",
    waitlistConsent: "w.sms_consent_at is not null",
    registered: "null::text",
  },
  after: {
    stopped: `exists (select 1 from jsonb_array_elements(public.sms_send_permission_facts(b.studio_id, b.phone) -> 'keywords') k where (k ->> 'stop_stands')::boolean)
         or exists (select 1 from opted_out o where o.phone = b.phone
                     and not (o.by_stop and (public.sms_send_permission_facts(b.studio_id, b.phone, o.at) ->> 'stamp_explained')::boolean))`,
    agreed: {
      confirmations: "public.sms_send_permission_facts(b.studio_id, b.phone) -> 'purposes' ? 'appointment_confirmations'",
      reminders: "public.sms_send_permission_facts(b.studio_id, b.phone) -> 'purposes' ? 'appointment_reminders'",
    },
    unitedStates: "false",
    waitlistConsent: "w.sms_consent_at is not null and w.sms_consent_text_version is not null",
    registered: "(select max(right(p.phone_e164, 4)) from public.sms_platform_numbers p)",
  },
};

export function continuitySql({ studio, phase, at }) {
  const rule = RULES[phase];
  if (!UUID.test(studio ?? "")) throw new Error("--studio <uuid> is required");
  if (!rule) throw new Error("--phase is before or after");
  if (!ISO_WITH_ZONE.test(at ?? "") || Number.isNaN(Date.parse(at))) throw new Error("--at <time> is required, ISO 8601 with a zone");
  return `with ask as (select '${studio.toLowerCase()}'::uuid as studio_id, '${at}'::timestamptz as at),
opted_out as (${OPTED_OUT_ROWS}
),
base as (
  select c.id, c.studio_id, coalesce(c.sms_consent_at <= ask.at, false) as consented, c.sms_opted_out_at, public.sms_normalized_phone(c.phone) as phone,
         coalesce(c.email, c.pending_email) is not null as has_email
    from public.clients c, ask where c.studio_id = ask.studio_id and c.archived_at is null and c.created_at <= ask.at
),
judged as (
  select b.*, substring(b.phone from '^\\+1([0-9]{3})[0-9]{7}$') = any (${codes(AREA_CODES.canada)}) as in_canada,
         substring(b.phone from '^\\+1([0-9]{3})[0-9]{7}$') = any (${codes(AREA_CODES.unitedStates)}) as in_united_states,
         b.phone is not null and (${rule.stopped}) as stopped,
         b.phone is not null and (${rule.agreed.confirmations}) as agreed_confirmations,
         b.phone is not null and (${rule.agreed.reminders}) as agreed_reminders
    from base b
),
verdict as (
  select j.*, consented and not stopped and agreed_confirmations and coalesce(in_canada, false) as confirm_canada,
         consented and not stopped and agreed_reminders and coalesce(in_canada, false) as remind_canada,
         consented and not stopped and agreed_reminders and coalesce(in_united_states, false) and ${rule.unitedStates} as remind_united_states
    from judged j
),
due as (
  select v.remind_canada, v.remind_united_states, v.has_email,
         a.starts_at > ask.at + interval '24 hours' and a.starts_at <= ask.at + interval '72 hours' and s.send_24h_sms_reminders as due_24h,
         a.starts_at > ask.at + interval '2 hours' and a.starts_at <= ask.at + interval '50 hours' and s.send_2h_sms_reminders as due_2h
    from ask join public.studios s on s.id = ask.studio_id
    join public.appointments a on a.studio_id = s.id and a.created_at <= ask.at
     and (a.status = 'confirmed' or a.status = 'cancelled' and a.cancelled_at > ask.at)
    join verdict v on v.id = a.client_id
),
sent as (
  select m.status from public.sms_outbound_messages m, ask
   where m.studio_id = ask.studio_id and m.claimed_at > ask.at - interval '7 days' and m.claimed_at <= ask.at and m.status <> 'skipped'
),
waiting as (
  select ${rule.waitlistConsent} as sendable, w.sms_consent_source = 'practitioner' as recorded_by_studio
    from public.new_client_waitlist_entries w, ask
   where w.studio_id = ask.studio_id and w.status in ('waiting', 'claimed', 'invited') and w.sms_opted_out_at is null and w.sms_consent_at <= ask.at
)
select jsonb_build_object(
  'phase', '${phase}', 'studio', ask.studio_id, 'at', ask.at,
  'country', (select j.payment_country from public.studio_payment_jurisdictions j where j.studio_id = ask.studio_id),
  'switches', (select jsonb_build_object('confirmations', s.send_confirmation_sms, 'reminder_24h', s.send_24h_sms_reminders,
                                         'reminder_2h', s.send_2h_sms_reminders, 'waitlist', s.send_waitlist_invitation_sms)
                 from public.studios s where s.id = ask.studio_id),
  'textable', (select jsonb_build_object('confirmations', count(*) filter (where confirm_canada), 'reminders', count(*) filter (where remind_canada),
                                         'united_states', count(*) filter (where remind_united_states),
                                         'without_email', count(*) filter (where remind_canada and not has_email)) from verdict),
  'not_textable', (select jsonb_build_object('no_consent', count(*) filter (where not consented), 'stopped', count(*) filter (where consented and stopped),
                                             'no_usable_phone', count(*) filter (where consented and phone is null)) from verdict),
  'waitlist', (select jsonb_build_object('sendable', count(*) filter (where sendable), 'recorded_by_studio', count(*) filter (where recorded_by_studio)) from waiting),
  'due_48h', (select jsonb_build_object('reminder_24h', count(*) filter (where due_24h and remind_canada), 'reminder_2h', count(*) filter (where due_2h and remind_canada),
                                        'united_states', count(*) filter (where (due_24h or due_2h) and remind_united_states),
                                        'without_email', count(*) filter (where (due_24h or due_2h) and remind_canada and not has_email)) from due),
  'last_7_days', (select jsonb_build_object('tried', count(*), 'delivered', count(*) filter (where status = 'delivered'),
                                            'failed', count(*) filter (where status in ('undelivered', 'failed', 'refused'))) from sent),
  'registered_number_ending', ${rule.registered}
) as result from ask;`;
}

const EXPECTED = {
  "textable.united_states": "US numbers: the carriers refused these texts before; Hone now skips them and email still goes",
  "due_48h.united_states": "US numbers, as above",
};
const NOT_COMPARED = new Set(["phase", "registered_number_ending"]);

function flatten(value, prefix = "") {
  return Object.entries(value ?? {}).flatMap(([key, v]) => (v !== null && typeof v === "object" ? flatten(v, `${prefix}${key}.`) : [[`${prefix}${key}`, v]]));
}

export function compareContinuity(before, after) {
  if (before?.phase !== "before" || after?.phase !== "after") return { ok: false, lines: ["STOP: give the before result first, then the after result"] };
  const lines = [];
  let ok = true;
  const stop = (line) => ((ok = false), lines.push(`STOP: ${line}`));
  const now = new Map(flatten(after));
  for (const [key, was] of flatten(before)) {
    if (NOT_COMPARED.has(key)) continue;
    const is = now.get(key);
    if (is === was) lines.push(`same: ${key} = ${was}`);
    else if (EXPECTED[key] && is === 0) lines.push(`expected: ${key} ${was} -> 0. ${EXPECTED[key]}`);
    else if (key === "last_7_days.delivered" && is > was) lines.push(`expected: ${key} ${was} -> ${is}. Delivery reports that arrived since`);
    else stop(`${key} was ${was}, is ${is}`);
  }
  if (before.country !== "CA") stop("the studio has no verified country of Canada, so the new release would send it nothing");
  if (before.waitlist?.recorded_by_studio > 0) stop("waitlist consents the studio recorded itself stop counting with 0410; the owner decides about them first");
  if (after.registered_number_ending) lines.push(`shared number on record ends in ${after.registered_number_ending}`);
  return { ok, lines };
}

// Constraint: accepts the bare object, a row, or the Supabase CLI's list of rows.
export function readResult(text) {
  let value = JSON.parse(text);
  if (Array.isArray(value?.rows)) value = value.rows;
  if (Array.isArray(value)) value = value[0];
  if (value?.result !== undefined) value = value.result;
  return typeof value === "string" ? JSON.parse(value) : value;
}

const isMain = import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
  const [command, ...rest] = process.argv.slice(2);
  const value = (name) => rest[rest.indexOf(name) + 1];
  try {
    if (command === "sql") {
      console.log(continuitySql({ studio: value("--studio"), phase: value("--phase"), at: value("--at") }));
    } else if (command === "compare" && rest.length === 2) {
      const [before, after] = rest.map((path) => readResult(readFileSync(path, "utf8")));
      const { ok, lines } = compareContinuity(before, after);
      console.log([...lines, ok ? "PASS: texting is unchanged except for the expected lines" : "FAIL: do not go on; see the STOP lines"].join("\n"));
      process.exitCode = ok ? 0 : 1;
    } else {
      console.log(USAGE);
      process.exitCode = command === "--help" ? 0 : 1;
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
