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

export async function runAttribution(client, req) {
  const r = await client.query("select public.attribute_legacy_sms_stops($1, $2) as r", [req.phone, req.actor]);
  const v = r.rows[0]?.r;
  if (!v || typeof v !== "object" || !ATTRIBUTION_RESULTS.has(v.result) || !Number.isInteger(v.rows) || v.rows < 0) {
    return { result: "error", rows: 0 };
  }
  return { result: v.result, rows: v.rows };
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
