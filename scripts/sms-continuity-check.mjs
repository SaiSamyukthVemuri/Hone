#!/usr/bin/env node
import { readFileSync } from "node:fs";

export const USAGE = [
  "Compare ONE studio's texting before and after a release (docs/runbooks/sms-p0-activation.md section 6). Read-only. Counts only.",
  "",
  "  node scripts/sms-continuity-check.mjs sql --studio <uuid> --phase before --at <time>   prints the SQL to run",
  "  node scripts/sms-continuity-check.mjs sql --studio <uuid> --phase after  --at <time>   plaintext ledger only",
  "  node scripts/sms-continuity-check.mjs read --studio <uuid> --phase after --at <time>   in-process protected read",
  "  node scripts/sms-continuity-check.mjs compare <before.json> <after.json>               exit 1 when texting changed",
  "",
  "'before' runs without 0409 and 'after' after the verified texting migrations through 0730. --at is an ISO 8601 time with a zone,",
  "taken once. For a protected ledger use read with HONE_OPS_DB_URL and the application's retained phone keyring in the environment,",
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
    stopped: () => `b.sms_opted_out_at is not null or exists (select 1 from opted_out o where o.phone = b.phone)`,
    agreed: { confirmations: "true", reminders: "true" },
    unitedStates: "true",
    waitlistConsent: "w.sms_consent_at is not null",
    registered: "null::text",
  },
  after: {
    stopped: (stamp) => `exists (select 1 from jsonb_array_elements(b.facts -> 'keywords') k where (k ->> 'stop_stands')::boolean)
         or exists (select 1 from opted_out o where o.phone = b.phone
                     and not (o.by_stop is true and (${stamp} ->> 'stamp_explained')::boolean))`,
    agreed: {
      confirmations: "b.facts -> 'purposes' ? 'appointment_confirmations' and public.sms_client_consent_version(b.studio_id, b.phone, 'appointment_confirmations', b.id) <> ''",
      reminders: "b.facts -> 'purposes' ? 'appointment_reminders' and public.sms_client_consent_version(b.studio_id, b.phone, 'appointment_reminders', b.id) <> ''",
    },
    unitedStates: "false",
    waitlistConsent: "w.sms_consent_at is not null and w.sms_consent_text_version is not null",
    registered: "(select max(right(p.phone_e164, 4)) from public.sms_platform_numbers p)",
  },
};

const STUDIO_ROWS = "from public.clients c, ask where c.studio_id = ask.studio_id and c.archived_at is null and c.created_at <= ask.at";
const PHONE = "public.sms_normalized_phone(c.phone)";

function scope({ studio, phase, at }) {
  if (typeof studio !== "string" || !UUID.test(studio)) throw new Error("--studio <uuid> is required");
  if (phase !== "before" && phase !== "after") throw new Error("--phase is before or after");
  if (typeof at !== "string" || !ISO_WITH_ZONE.test(at) || Number.isNaN(Date.parse(at))) throw new Error("--at <time> is required, ISO 8601 with a zone");
  return `with ask as (select '${studio.toLowerCase()}'::uuid as studio_id, '${at}'::timestamptz as at)`;
}

export function continuitySql(request, env = process.env) {
  scope(request);
  if (request.phase === "after" && (env.SMS_PHONE_HASH_KEYS || env.SMS_PHONE_HASH_ACTIVE_KEY)) {
    throw new Error("use read for a protected ledger");
  }
  return countsSql(request, false);
}

function countsSql(request, protectedRead) {
  const opening = scope(request);
  const { phase } = request;
  const rule = RULES[phase];
  const hashes = protectedRead ? ", $1::jsonb -> ((row_number() over (order by c.id) - 1)::int) as hashes" : "";
  const normal = protectedRead
    ? "public.sms_send_permission_facts(b.studio_id, b.phone, null, b.hashes, $2::text[])"
    : "public.sms_send_permission_facts(b.studio_id, b.phone)";
  const stamp = protectedRead
    ? "public.sms_send_permission_facts(b.studio_id, b.phone, o.at, b.hashes, $2::text[])"
    : "public.sms_send_permission_facts(b.studio_id, b.phone, o.at)";
  const facts = phase === "after" ? `, case when b.phone is not null then ${normal} end as facts` : "";
  // Security: a historical waitlist key can block a shared send even without any keyword rows.
  const keyEvidence = protectedRead ? "and (hash_key_id is null or hash_key_id <> all ($2::text[]))" : "";
  const wide = protectedRead
    ? "public.sms_send_permission_facts(null, b.phone, null, b.hashes, $2::text[])"
    : "public.sms_send_permission_facts(null, b.phone)";
  const protectedChecks = protectedRead ? `
  and current_setting('transaction_isolation') in ('repeatable read', 'serializable')
  and (select count(*) from base) = jsonb_array_length($1::jsonb)
  and not exists (select 1 from base b where b.phone is not null
                   and (b.hashes is null or jsonb_array_length(b.hashes) <> cardinality($2::text[])
                        or b.facts -> 'keyring_gap' is distinct from 'false'::jsonb))` : "";
  const aggregateSources = ["clients", "new_client_waitlist_entries", "appointments", "studios",
    "studio_payment_jurisdictions", "sms_outbound_messages"];
  if (phase === "after") aggregateSources.push("sms_keyword_events", "waitlist_sms_reconsent_events", "sms_platform_numbers");
  const visible = aggregateSources.map((table) => `not pg_catalog.row_security_active('public.${table}'::regclass)`).join(" and ");
  const complete = phase === "before" ? visible : `${visible} and
  not exists (select 1 from public.sms_keyword_events where phone_hash is not null ${keyEvidence})
  and not exists (select 1 from public.waitlist_sms_reconsent_events where choice = 'texts' ${keyEvidence})
  ${protectedChecks}
  and not exists (select 1 from base b where b.phone is not null and
                    jsonb_typeof(${wide} -> 'shared_stop_accounts') is distinct from 'array')`;
  return `${opening},
opted_out as (${OPTED_OUT_ROWS}
),
phones as (
  select c.id, c.studio_id, coalesce(c.sms_consent_at <= ask.at, false) as consented, c.sms_opted_out_at, ${PHONE} as phone,
         coalesce(c.email, c.pending_email) is not null as has_email${hashes}
    ${STUDIO_ROWS}
),
base as materialized (
  select b.*${facts} from phones b
),
judged as (
  select b.*, substring(b.phone from '^\\+1([0-9]{3})[0-9]{7}$') = any (${codes(AREA_CODES.canada)}) as in_canada,
         substring(b.phone from '^\\+1([0-9]{3})[0-9]{7}$') = any (${codes(AREA_CODES.unitedStates)}) as in_united_states,
         b.phone is not null and (${rule.stopped(stamp)}) as stopped,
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
select case when ${complete} then jsonb_build_object(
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
) end as result from ask;`;
}

async function keyring(env) {
  const { loadPhoneHashKeyring, hashPhoneUnderKey } = await import("../lib/sms/phone-hash-core.ts");
  const ring = loadPhoneHashKeyring({ ...env, VERCEL_ENV: "production" });
  if (!ring.ok) throw new Error("complete phone keyring required");
  const { keys } = ring.keyring;
  return {
    ids: keys.map((k) => k.id),
    hashes(phone) {
      if (phone === null) return [];
      if (typeof phone !== "string" || !/^\+[0-9]{8,15}$/.test(phone)) throw new Error("invalid normalized phone");
      return keys.map((k) => ({ key_id: k.id, hash: hashPhoneUnderKey(k.key, phone) }));
    },
  };
}

export async function prepareHashedSnapshot(request, env) {
  const opening = scope(request);
  if (request.phase !== "after") throw new Error("protected read requires --phase after");
  const ring = await keyring(env);
  const read = `${opening} select ${PHONE} as phone ${STUDIO_ROWS} order by c.id`;
  const count = countsSql(request, true);
  return async (query) => {
    const { rows } = await query(read);
    const evidence = rows.map(({ phone }) => ring.hashes(phone));
    const reply = await query(count, [JSON.stringify(evidence), ring.ids]);
    const result = reply.rows.length === 1 && reply.rows[0].result;
    if (!completeResult(result) || result.studio !== request.studio.toLowerCase() || result.phase !== "after" ||
        !sameInstant(result.at, request.at)) return null;
    return result;
  };
}

export async function readHashedContinuity(client, request, env = process.env) {
  const read = await prepareHashedSnapshot(request, env);
  let result;
  try {
    await client.query("begin isolation level repeatable read read only");
    await client.query("set local statement_timeout = '60s'");
    result = await read(client.query.bind(client));
    await client.query("rollback");
  } catch {
    await client.query("rollback").catch(() => undefined);
    throw new Error("continuity read failed");
  }
  if (!result) throw new Error("incomplete continuity evidence");
  return result;
}

async function readConfigured(request) {
  scope(request);
  if (request.phase !== "after") throw new Error("protected read requires --phase after");
  if (!process.env.HONE_OPS_DB_URL) throw new Error("HONE_OPS_DB_URL is required");
  try {
    await import("./register-ts-imports.mjs");
    await keyring(process.env);
    const { default: pg } = await import("pg");
    const client = new pg.Client({ connectionString: process.env.HONE_OPS_DB_URL, connectionTimeoutMillis: 10000 });
    try {
      await client.connect();
      return await readHashedContinuity(client, request);
    } finally {
      await client.end();
    }
  } catch {
    throw new Error("protected continuity check failed. Verify the connection, complete keyring and permission reader before continuing");
  }
}

// Security: never print arbitrary keys or values from an unverified result.
const groups = {
  switches: ["confirmations", "reminder_24h", "reminder_2h", "waitlist"],
  textable: ["confirmations", "reminders", "united_states", "without_email"],
  not_textable: ["no_consent", "stopped", "no_usable_phone"],
  waitlist: ["sendable", "recorded_by_studio"],
  due_48h: ["reminder_24h", "reminder_2h", "united_states", "without_email"],
  last_7_days: ["tried", "delivered", "failed"],
};
const fields = ["phase", "studio", "at", "country", "registered_number_ending", ...Object.keys(groups)];
const exact = (obj, keys) => obj !== null && typeof obj === "object" && !Array.isArray(obj) &&
  Object.keys(obj).length === keys.length && keys.every((key) => Object.hasOwn(obj, key));
const validAt = (at) => typeof at === "string" && ISO_WITH_ZONE.test(at) && Number.isFinite(Date.parse(at));
function sameInstant(a, b) {
  const subMs = (s) => (s.match(/\.(\d+)/)?.[1] ?? "").padEnd(6, "0").slice(3);
  return Date.parse(a) === Date.parse(b) && subMs(a) === subMs(b);
}

function completeResult(value) {
  if (!exact(value, fields) || !["before", "after"].includes(value.phase) ||
      typeof value.studio !== "string" || !UUID.test(value.studio) || !validAt(value.at) || ![null, "CA", "US"].includes(value.country)) return false;
  const ending = value.registered_number_ending;
  if (ending !== null && (value.phase !== "after" || typeof ending !== "string" || !/^\d{4}$/.test(ending))) return false;
  return Object.entries(groups).every(([name, keys]) => {
    const group = value[name];
    return exact(group, keys) && keys.every((key) => name === "switches"
      ? typeof group[key] === "boolean"
      : Number.isSafeInteger(group[key]) && group[key] >= 0);
  });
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
  if (!completeResult(before) || !completeResult(after)) {
    if (completeResult(before)) {
      for (const [group, keys] of Object.entries(groups)) {
        const key = keys.find((k) => after[group]?.[k] === undefined);
        if (key) return { ok:false, lines:[`STOP: ${group}.${key} was ${before[group][key]}, is undefined`] };
      }
    }
    return { ok:false, lines:["STOP: invalid continuity result"] };
  }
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
  try {
    let value = JSON.parse(text);
    if (Array.isArray(value?.rows)) value = value.rows;
    if (Array.isArray(value)) {
      if (value.length !== 1) throw new Error();
      value = value[0];
    }
    if (exact(value, ["result"])) value = value.result;
    if (typeof value === "string") value = JSON.parse(value);
    if (!completeResult(value)) throw new Error();
    return value;
  } catch {
    throw new Error("invalid continuity result");
  }
}

const isMain = import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
  const [command, ...rest] = process.argv.slice(2);
  const value = (name) => rest[rest.indexOf(name) + 1];
  try {
    if (command === "read" || command === "sql") {
      if (rest.length !== 6 || !["--studio", "--phase", "--at"].every((key) => rest.includes(key))) throw new Error(USAGE);
      const request = { studio: value("--studio"), phase: value("--phase"), at: value("--at") };
      console.log(command === "read" ? JSON.stringify(await readConfigured(request)) : continuitySql(request));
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
    console.error(command === "compare" ? "invalid continuity result" : error.message);
    process.exitCode = 1;
  }
}
