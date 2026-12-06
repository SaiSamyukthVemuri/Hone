#!/usr/bin/env node
// HON-93 / 0427 -- list one of Hone's OWN sending identities (the shared number and/or its Messaging Service) so that:
//   - no studio can ever claim, adopt or finalize it as its sender (a trigger on studio_sms_senders refuses it), and
//   - a STOP sent to it always reads as an unknown-sender STOP that blocks every studio's texts (sms_send_permission_facts).
//
//   node scripts/sms-platform-number.mjs --actor <handle> [--phone +1XXXXXXXXXX] [--service MG...]
//
// Append-only: a listed identity is never removed. Hone's own number is not personal data, but it still comes from the operator, never
// from this repository. The database URL comes ONLY from HONE_OPS_DB_URL in the environment, never an argument. A production write needs
// Sam's per-change authorization.

const E164 = /^\+[1-9][0-9]{7,14}$/;
const MG = /^MG[0-9a-fA-F]{32}$/;

/** Pure: the request, or an error. Exported for the test. */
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

/** The function's answer: the result, and which identities it ADDED (only the ones not already listed). Anything else is an error. */
export async function runPlatform(client, req) {
  const r = await client.query("select public.register_sms_platform_number($1, $2, $3) as r", [req.phone, req.service, req.actor]);
  const v = r.rows[0]?.r;
  if (!v || typeof v !== "object" || !RESULTS.has(v.result) || !Array.isArray(v.added) || !v.added.every((a) => IDENTITIES.has(a))) {
    return { result: "error", added: [] };
  }
  return { result: v.result, added: [...v.added] };
}

/** The command's exit code: 0 only when every identity is listed and none is held by a studio (the launch gate stops otherwise). */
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
    // e.g. {"result":"registered","added":["phone"]}: the number was new, the Messaging Service was already listed.
    // registered_held_by_studio also fails: a studio already uses that identity, and the runbook says stop (Privacy addendum I.2).
    process.exitCode = exitCodeFor(out.result);
  } finally {
    await client.end();
  }
}
