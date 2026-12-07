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
  return { phone, service, actor };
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
  return result === "registered" || result === "already_registered" ? 0 : 1;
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
    const out = await runPlatform(client, req);
    console.log(JSON.stringify(out));
    process.exitCode = exitCodeFor(out.result);
  } finally {
    await client.end();
  }
}
