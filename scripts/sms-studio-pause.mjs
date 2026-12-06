#!/usr/bin/env node
// HON-93 / 0427 -- pause or resume ONE studio's SMS, with an audited actor and reason (docs/runbooks/sms-account-suspension.md).
//
//   node scripts/sms-studio-pause.mjs --studio <uuid> --state                                     # read only
//   node scripts/sms-studio-pause.mjs --studio <uuid> --pause  --actor <handle> --reason "<why>"
//   node scripts/sms-studio-pause.mjs --studio <uuid> --resume --actor <handle> --reason "<why>"
//
// A pause takes effect on the next send: resolve_approved_studio_sms_sender returns no sender for a paused studio, so appointment
// confirmations and reminders, waitlist invitations and join acknowledgements for it are skipped. Other studios are untouched.
//
// The database URL is a credential: it comes ONLY from the environment variable HONE_OPS_DB_URL, never an argument. Set it for the one
// command (read -rs), then unset it. A write to production needs Sam's per-change authorization. The reason is stored verbatim: never
// put a client name, a phone number or message text in it.

export const USAGE = [
  "Pause or resume ONE studio's SMS (docs/runbooks/sms-account-suspension.md).",
  "",
  "  node scripts/sms-studio-pause.mjs --studio <uuid> --state",
  "  node scripts/sms-studio-pause.mjs --studio <uuid> --pause  --actor <handle> --reason \"<why>\"",
  "  node scripts/sms-studio-pause.mjs --studio <uuid> --resume --actor <handle> --reason \"<why>\"",
  "",
  "The reason is stored verbatim in an append-only history: never put a client name, a phone number or message text in it.",
  "The database URL comes only from HONE_OPS_DB_URL in the environment (read -rs), never an argument.",
].join("\n");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Pure: the request this command line asks for, or an error. Exported for the test. */
export function parsePauseArgs(argv) {
  if (argv.includes("--help") || argv.includes("-h")) return { mode: "help" };
  const has = (name) => argv.includes(name);
  const value = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 && i + 1 < argv.length && !argv[i + 1].startsWith("--") ? argv[i + 1] : undefined;
  };
  if (argv.some((a) => a === "--db-url" || a.startsWith("--db-url="))) {
    return { error: "refused: the database URL is never taken from the command line; set HONE_OPS_DB_URL for this one command" };
  }
  const studio = value("--studio");
  if (!studio || !UUID.test(studio)) return { error: "--studio <uuid> is required" };
  const modes = ["--state", "--pause", "--resume"].filter(has);
  if (modes.length !== 1) return { error: "exactly one of --state, --pause, --resume" };
  if (modes[0] === "--state") return { mode: "state", studio: studio.toLowerCase() };
  const actor = value("--actor")?.trim();
  const reason = value("--reason")?.trim();
  if (!actor || actor.length > 80) return { error: "--actor <handle> is required (at most 80 characters)" };
  if (!reason || reason.length < 3 || reason.length > 500) return { error: "--reason is required (3 to 500 characters)" };
  return { mode: modes[0] === "--pause" ? "pause" : "resume", studio: studio.toLowerCase(), actor, reason };
}

/** Run one request on a connected client with a `query(text, values)` method. Returns what to print. */
export async function runPause(client, req) {
  if (req.mode === "state") {
    const r = await client.query("select public.studio_sms_pause_state($1) as s", [req.studio]);
    return { state: r.rows[0].s };
  }
  const r = await client.query("select public.set_studio_sms_pause($1, $2, $3, $4) as r", [
    req.studio,
    req.mode === "pause",
    req.actor,
    req.reason,
  ]);
  const result = String(r.rows[0].r);
  const s = await client.query("select public.studio_sms_pause_state($1) as s", [req.studio]);
  return { result, state: s.rows[0].s };
}

const isMain = import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
  const req = parsePauseArgs(process.argv.slice(2));
  if (req.mode === "help") {
    console.log(USAGE);
    process.exit(0);
  }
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
    const out = await runPause(client, req);
    console.log(JSON.stringify(out));
    if (out.result && !["paused", "resumed", "already_paused", "already_resumed"].includes(out.result)) process.exitCode = 1;
  } finally {
    await client.end();
  }
}
