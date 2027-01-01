#!/usr/bin/env node
import "./register-ts-imports.mjs";

const { ledgerPhoneArgs } = await import("../lib/sms/phone-hash-core.ts");

export const USAGE = [
  "Record ONE missed STOP when the phone hash keys are set (docs/runbooks/sms-p0-activation.md section 6). Dry run unless --apply.",
  "",
  "  node scripts/sms-record-stop.mjs --message-sid <SM id> --sent-to known|unknown [--apply]",
  "",
  "The numbers come from standard input, never from the command line: the message's From on line 1 and, with --sent-to known, its To on",
  "line 2, each written as + and digits. The runbook says when the To counts as unknown: that STOP blocks every number for good.",
  "HONE_OPS_DB_URL, SMS_PHONE_HASH_KEYS and SMS_PHONE_HASH_ACTIVE_KEY come from the environment.",
  "It records a STOP only, never a START or a consent. It prints a result word, never a number, a hash or a key. Repeating it is safe.",
].join("\n");

const MESSAGE_SID = /^(SM|MM)[0-9a-fA-F]{32}(shared)?$/;
const E164 = /^\+[1-9]\d{7,14}$/;

// Security: an error here never repeats what was typed, because it may be a phone number.
export function parseRecordArgs(argv) {
  if (argv.includes("--help") || argv.includes("-h")) return { mode: "help" };
  const given = new Map();
  for (let i = 0; i < argv.length; i += 1) {
    const name = argv[i];
    if (!["--message-sid", "--sent-to", "--apply"].includes(name) || given.has(name)) {
      return { error: "refused: only --message-sid, --sent-to and --apply, once each. Numbers and the database URL never go on the command line" };
    }
    given.set(name, name === "--apply" ? true : argv[(i += 1)]);
  }
  const sid = given.get("--message-sid");
  if (!MESSAGE_SID.test(sid ?? "")) return { error: "--message-sid must be a Twilio message id (SM or MM and 32 hex characters)" };
  const sentTo = given.get("--sent-to");
  if (sentTo !== "known" && sentTo !== "unknown") return { error: "--sent-to must be known or unknown" };
  return { mode: given.has("--apply") ? "apply" : "dry-run", sid, sentTo };
}

export function parseNumbers(text, sentTo) {
  const lines = text.trim().split(/\r?\n/).map((line) => line.trim());
  const expected = sentTo === "known" ? 2 : 1;
  if (lines.length !== expected || lines.some((line) => !E164.test(line))) {
    return { error: `standard input must hold exactly ${expected === 2 ? "two lines, the From and the To" : "one line, the From"}, each as + and digits` };
  }
  const [from, to = null] = lines;
  return from === to ? { error: "the From and the To are the same number" } : { from, to };
}

const STATE = `
  with given as (select * from unnest($3::text[], $4::text[]) g (key_id, hash)),
  hone as (select phone_number as number from public.studio_sms_senders union all select phone_e164 from public.sms_platform_numbers)
  select exists (select 1 from public.sms_keyword_events k where k.hash_key_id <> all ($3::text[])) as key_missing,
         exists (select 1 from hone where number = $2) as from_is_hone,
         $5::text is not null and not exists (select 1 from hone where number = $5) as to_is_not_hone,
         exists (select 1 from public.sms_inbound_receipts r where r.message_sid = $1) as used,
         exists (select 1 from public.sms_keyword_events k
                  where k.message_sid = $1 and k.kind = 'stop'
                    and (k.phone_e164 = $2 or exists (select 1 from given g where g.key_id = k.hash_key_id and g.hash = encode(k.phone_hash, 'hex')))) as on_file,
         exists (select 1 from public.sms_stop_holds h where h.message_sid = $1 and h.proof_digest is not null) as held`;

function verdict(state) {
  if (state.key_missing) return "refused_a_key_is_missing";
  if (state.from_is_hone) return "refused_from_is_a_hone_number";
  if (state.to_is_not_hone) return "refused_to_is_not_a_hone_number";
  if (state.used) return state.on_file ? "duplicate" : "refused_id_used_for_something_else";
  return state.held ? "refused_waits_for_a_signed_retry" : "would_record";
}

export const succeeded = (result) => ["would_record", "recorded", "duplicate"].includes(result);

export async function runRecord(client, req, hashed) {
  const keys = hashed.p_phone_hashes;
  const read = async () => {
    const { rows } = await client.query(STATE, [req.sid, req.from, keys.map((k) => k.key_id), keys.map((k) => k.hash), req.to]);
    return verdict(rows[0]);
  };
  // Constraint: record_sms_keyword refuses any isolation level but read committed.
  await client.query(req.mode === "apply" ? "begin isolation level read committed" : "begin read only");
  try {
    await client.query("set local lock_timeout = '5s'");
    // Security: a role that sees only some rows gets an error, never a partial answer.
    await client.query("set local row_security = off");
    let result = await read();
    if (req.mode === "apply" && result === "would_record") {
      const { rows } = await client.query("select public.record_sms_keyword($1, $2, 'stop', $3, $4::jsonb, $5, $6::text[]) as recorded", [
        req.to, req.from, req.sid, JSON.stringify(keys), hashed.p_active_key_id, hashed.p_key_ids,
      ]);
      // Constraint: success is claimed only once the ledger shows this STOP for this phone.
      const after = await read();
      result = after === "duplicate" ? rows[0].recorded : after;
      if (!["recorded", "duplicate"].includes(result)) throw new Error("the STOP is not in the ledger");
    }
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  }
}

function fail(message) {
  console.error(message);
  process.exit(1);
}

const isMain = import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
  const req = parseRecordArgs(process.argv.slice(2));
  if (req.mode === "help") {
    console.log(USAGE);
    process.exit(0);
  }
  if (req.error) fail(`${req.error}\n\n${USAGE}`);
  if (!process.env.HONE_OPS_DB_URL) fail("HONE_OPS_DB_URL is required");
  // Security: a number typed at a terminal would stay on the screen.
  if (process.stdin.isTTY) fail("refused: pipe the numbers in, as the runbook shows");
  let text = "";
  for await (const chunk of process.stdin.setEncoding("utf8")) text += chunk;
  const numbers = parseNumbers(text, req.sentTo);
  if (numbers.error) fail(numbers.error);
  const hashed = ledgerPhoneArgs(numbers.from, { ...process.env, VERCEL_ENV: "production" });
  if (!hashed.ok) fail(`no usable phone hash keys: ${hashed.reason}`);
  const { default: pg } = await import("pg");
  const client = new pg.Client({ connectionString: process.env.HONE_OPS_DB_URL });
  try {
    await client.connect();
    const result = await runRecord(client, { ...req, ...numbers }, hashed.args);
    console.log(JSON.stringify({ mode: req.mode, result }));
    process.exitCode = succeeded(result) ? 0 : 1;
  } catch (error) {
    // Security: a Postgres error can hold the number, so only its code is printed.
    console.error(`failed (${error?.code ?? "no code"}). Nothing is known to be recorded. Repeating it is safe.`);
    process.exitCode = 1;
  } finally {
    await client.end().catch(() => undefined);
  }
}
