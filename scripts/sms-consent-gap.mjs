#!/usr/bin/env node

export const USAGE = [
  "Copy the text consents ONE studio's clients gave to an application that wrote only the client row, into the consent ledger",
  "(docs/runbooks/sms-p0-activation.md section 6). Those are the consents taken after 0409 was applied and before the new",
  "application was live, or while a rollback was live. Counts only: no client detail is printed.",
  "",
  "  node scripts/sms-consent-gap.mjs --studio <uuid> --from <time> --to <time>            counts, changes nothing",
  "  node scripts/sms-consent-gap.mjs --studio <uuid> --from <time> --to <time> --apply    writes them",
  "",
  "Times are ISO 8601 with a zone, such as 2026-12-22T06:00:00Z.",
  "--to is the moment the new application went live. A later time could copy a consent whose client was told texts are off.",
  "The database URL comes only from HONE_OPS_DB_URL in the environment (read -rs), never an argument.",
].join("\n");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_WITH_ZONE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$/;

export function parseGapArgs(argv) {
  if (argv.includes("--help") || argv.includes("-h")) return { mode: "help" };
  if (argv.some((a) => a === "--db-url" || a.startsWith("--db-url="))) {
    return { error: "refused: the database URL is never taken from the command line; set HONE_OPS_DB_URL for this one command" };
  }
  const value = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 && i + 1 < argv.length && !argv[i + 1].startsWith("--") ? argv[i + 1] : undefined;
  };
  const studio = value("--studio");
  if (!studio || !UUID.test(studio)) return { error: "--studio <uuid> is required" };
  const [from, to] = [value("--from"), value("--to")];
  for (const [name, at] of [["--from", from], ["--to", to]]) {
    if (!at || !ISO_WITH_ZONE.test(at) || Number.isNaN(Date.parse(at))) return { error: `${name} <time> is required, ISO 8601 with a zone` };
  }
  if (Date.parse(from) >= Date.parse(to)) return { error: "--from must be before --to" };
  return { mode: argv.includes("--apply") ? "apply" : "count", studio: studio.toLowerCase(), from, to };
}

// Constraint: 0409's own definition of a valid recorded consent, narrowed to one studio and one window.
const IN_WINDOW = `
  select c.id, c.studio_id, public.sms_normalized_phone(c.phone) as phone, c.sms_consent_at,
         c.sms_opted_out_at is not null or c.sms_opt_out_source is not null
           or exists (select 1 from public.clients o
                       where (o.sms_opted_out_at is not null or o.sms_opt_out_source is not null)
                         and public.sms_normalized_phone(o.phone) = public.sms_normalized_phone(c.phone))
           or exists (select 1 from public.new_client_waitlist_entries w
                       where (w.sms_opted_out_at is not null or w.sms_opt_out_source is not null)
                         and public.sms_normalized_phone(w.phone) = public.sms_normalized_phone(c.phone)) as opted_out
    from public.clients c
   where c.studio_id = $1::uuid and c.sms_consent_source = 'public_booking'
     and c.sms_consent_at >= $2::timestamptz and c.sms_consent_at < $3::timestamptz`;
const MISSING = `
  select g.*, p.purpose
    from in_window g
   cross join (values ('appointment_confirmations'::public.sms_consent_purpose), ('appointment_reminders'::public.sms_consent_purpose)) p (purpose)
   where g.phone is not null and not g.opted_out
     and not exists (select 1 from public.sms_consent_events e
                      where e.studio_id = g.studio_id and e.phone_e164 = g.phone and e.purpose = p.purpose)`;

const COUNT = `with in_window as (${IN_WINDOW}), missing as (${MISSING})
select count(*)::int as consents_on_the_row,
       count(*) filter (where phone is null)::int as no_usable_phone,
       count(*) filter (where phone is not null and opted_out)::int as opted_out,
       (select count(distinct id)::int from missing) as missing_from_the_ledger
  from in_window`;

const COPY = `with in_window as (${IN_WINDOW}), missing as (${MISSING}), copied as (
insert into public.sms_consent_events (studio_id, client_id, phone_e164, purpose, source, wording_text, wording_version, created_at)
select studio_id, id, phone, purpose, 'legacy_client_row',
       'Carried over from the client record (clients.sms_consent_at, source public_booking): agreed on the booking form to appointment confirmations and reminders.',
       'legacy_client_row_v1', sms_consent_at
  from missing
returning client_id)
select count(distinct client_id)::int as copied from copied`;

export async function runGap(client, req) {
  const params = [req.studio, req.from, req.to];
  await client.query(req.mode === "apply" ? "begin" : "begin read only");
  try {
    await client.query("set local lock_timeout = '5s'");
    // Constraint: the count and the copy see one set of rows, and two runs cannot both copy.
    if (req.mode === "apply") await client.query("lock table public.sms_consent_events in share row exclusive mode");
    const counts = (await client.query(COUNT, params)).rows[0];
    const copied = req.mode === "apply" ? (await client.query(COPY, params)).rows[0].copied : 0;
    if (req.mode === "apply" && copied !== counts.missing_from_the_ledger) throw new Error("the copy did not match the count; nothing was written");
    await client.query("commit");
    return { ...counts, copied };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  }
}

const isMain = import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
  const req = parseGapArgs(process.argv.slice(2));
  if (req.mode === "help") {
    console.log(USAGE);
    process.exit(0);
  }
  if (req.error) {
    console.error(`${req.error}\n\n${USAGE}`);
    process.exit(1);
  }
  const dbUrl = process.env.HONE_OPS_DB_URL;
  if (!dbUrl) {
    console.error("HONE_OPS_DB_URL is required");
    process.exit(1);
  }
  const { default: pg } = await import("pg");
  const client = new pg.Client({ connectionString: dbUrl });
  await client.connect();
  try {
    console.log(JSON.stringify(await runGap(client, req)));
  } catch (error) {
    // Security: a Postgres error detail can hold a row, so only its code is printed.
    console.error(`failed, nothing was written (${error?.code ?? "no code"})`);
    process.exitCode = 1;
  } finally {
    await client.end();
  }
}
