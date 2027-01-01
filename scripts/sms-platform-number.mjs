#!/usr/bin/env node

const E164 = /^\+[1-9][0-9]{7,14}$/;
const MG = /^MG[0-9a-fA-F]{32}$/;

export function parsePlatformArgs(argv) {
  const value = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 && i + 1 < argv.length && !argv[i + 1].startsWith("--") ? argv[i + 1] : undefined;
  };
  if (argv.some((a) => a === "--db-url" || a.startsWith("--db-url="))) {
    return { error: "refused: the database URL is never taken from the command line; set HONE_OPS_DB_URL for this one command" };
  }
  const phone = value("--phone") ?? null;
  const service = value("--service") ?? null;
  const actor = value("--actor")?.trim();
  if (!actor || actor.length > 80) return { error: "--actor <handle> is required (at most 80 characters)" };
  if (!phone && !service) return { error: "give --phone, --service, or both" };
  if (phone && !E164.test(phone)) return { error: "--phone must be E.164" };
  if (service && !MG.test(service)) return { error: "--service must be a Messaging Service id (MG + 32 hex)" };
  if (argv.includes("--attribute-legacy-stops")) {
    if (!phone || service) return { error: "--attribute-legacy-stops takes --phone (the shared number) and no --service" };
    return { phone, service: null, actor, attribute: true };
  }
  return { phone, service, actor };
}

const ATTRIBUTION_RESULTS = new Set([
  "attributed",
  "already_attributed",
  "not_a_platform_number",
  "held_by_studio",
  "attributed_to_another_number",
  "invalid_input",
]);

// Security: these STOPs block every number for good (SMS Terms), so each is first kept with no sender.
export const KEEP_FOR_EVERY_NUMBER = `
  select public.record_sms_keyword(null, k.phone_e164, 'stop', 'held' || pg_catalog.replace(k.id::text, '-', ''),
           case when k.phone_hash is null then null else pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
             'key_id', k.hash_key_id, 'hash', pg_catalog.encode(k.phone_hash, 'hex'))) end,
           k.hash_key_id,
           case when k.phone_hash is null then null else (select pg_catalog.array_agg(distinct x.hash_key_id)
             from public.sms_keyword_events x where x.hash_key_id is not null) end) as kept
    from public.sms_keyword_events k
   where k.sender_e164 is null and k.kind = 'stop' and k.source = 'legacy_row_opt_out'`;

export async function runAttribution(client, req) {
  await client.query("begin");
  try {
    const kept = (await client.query(KEEP_FOR_EVERY_NUMBER)).rows.filter((row) => row.kept === "recorded" || row.kept === "duplicate").length;
    const v = (await client.query("select public.attribute_legacy_sms_stops($1, $2) as r", [req.phone, req.actor])).rows[0]?.r;
    const known = v && typeof v === "object" && ATTRIBUTION_RESULTS.has(v.result) && Number.isInteger(v.rows) && v.rows >= 0;
    const done = known && exitCodeFor(v.result) === 0 && v.rows === kept;
    await client.query(done ? "commit" : "rollback");
    if (done) return { result: v.result, rows: v.rows, kept };
    return { result: known && exitCodeFor(v.result) !== 0 ? v.result : "error", rows: 0, kept: 0 };
  } catch (error) {
    await client.query("rollback");
    // Constraint: 0423 refuses a STOP without its hash once hashed rows exist.
    if (error?.code === "55000") return { result: "hash_the_old_stops_first", rows: 0, kept: 0 };
    throw error;
  }
}

const RESULTS = new Set(["registered", "registered_held_by_studio", "already_registered", "invalid_input"]);
const IDENTITIES = new Set(["phone", "messaging_service"]);

export async function runPlatform(client, req) {
  const r = await client.query("select public.register_sms_platform_number($1, $2, $3) as r", [req.phone, req.service, req.actor]);
  const v = r.rows[0]?.r;
  if (!v || typeof v !== "object" || !RESULTS.has(v.result) || !Array.isArray(v.added) || !v.added.every((a) => IDENTITIES.has(a))) {
    return { result: "error", added: [] };
  }
  return { result: v.result, added: [...v.added] };
}

export function exitCodeFor(result) {
  return ["registered", "already_registered", "attributed", "already_attributed"].includes(result) ? 0 : 1;
}

const isMain = import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
  const req = parsePlatformArgs(process.argv.slice(2));
  if (req.error) {
    console.error(req.error);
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
    const out = req.attribute ? await runAttribution(client, req) : await runPlatform(client, req);
    console.log(JSON.stringify(out));
    process.exitCode = exitCodeFor(out.result);
  } finally {
    await client.end();
  }
}
