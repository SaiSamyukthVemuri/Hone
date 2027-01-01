import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ledgerPhoneArgs } from "@/lib/sms/phone-hash-core";
// @ts-expect-error -- a plain .mjs operator script with no type declarations
import { parseNumbers, parseRecordArgs, runRecord, succeeded, USAGE } from "../../scripts/sms-record-stop.mjs";

const SID = `SM${"0a".repeat(16)}`;
const FROM = "+16475550301";
const TO = "+16045550100";
const KEY = randomBytes(32).toString("base64");
const KEYS = { SMS_PHONE_HASH_KEYS: JSON.stringify({ k1: KEY }), SMS_PHONE_HASH_ACTIVE_KEY: "k1" };
const hashed = (() => {
  const r = ledgerPhoneArgs(FROM, KEYS);
  if (!r.ok) throw new Error(r.reason);
  return r.args;
})();

describe("what the command line may say", () => {
  it("is a dry run unless --apply", () => {
    expect(parseRecordArgs(["--message-sid", SID, "--sent-to", "known"])).toEqual({ mode: "dry-run", sid: SID, sentTo: "known" });
    expect(parseRecordArgs(["--apply", "--message-sid", `${SID}shared`, "--sent-to", "unknown"])).toEqual({ mode: "apply", sid: `${SID}shared`, sentTo: "unknown" });
    expect(parseRecordArgs(["--help"])).toEqual({ mode: "help" });
  });
  it.each<[string, string[]]>([
    ["no message id", ["--sent-to", "known"]],
    ["a phone number as the message id", ["--message-sid", "16475550301", "--sent-to", "known"]],
    ["no word on where it was sent", ["--message-sid", SID]],
    ["another word there", ["--message-sid", SID, "--sent-to", TO]],
    ["the number as an option", ["--message-sid", SID, "--sent-to", "known", "--from", FROM]],
    ["the number on its own", ["--message-sid", SID, "--sent-to", "known", FROM]],
    ["a START", ["--message-sid", SID, "--sent-to", "known", "--kind", "start"]],
    ["a database URL", [`--db-url=postgres://x/${FROM}`, "--message-sid", SID, "--sent-to", "known"]],
    ["an option twice", ["--message-sid", SID, "--sent-to", "known", "--apply", "--apply"]],
  ])("refuses %s, and repeats nothing that was typed", (_name, argv) => {
    const { error, mode } = parseRecordArgs(argv);
    expect(mode).toBeUndefined();
    expect(error).toBeTruthy();
    expect(error).not.toMatch(/6475550301|6045550100|postgres/);
  });
});

describe("the numbers on standard input", () => {
  it("are the From, and the To when it is known", () => {
    expect(parseNumbers(`${FROM}\n${TO}\n`, "known")).toEqual({ from: FROM, to: TO });
    expect(parseNumbers(`${FROM}\r\n`, "unknown")).toEqual({ from: FROM, to: null });
  });
  it.each<[string, string, string]>([
    ["nothing", "", "unknown"],
    ["a missing To", FROM, "known"],
    ["a To that would be ignored", `${FROM}\n${TO}`, "unknown"],
    ["an empty To", `${FROM}\n\n`, "known"],
    ["a number without +", "6475550301", "unknown"],
    ["a number with more after it", `${FROM} x22`, "unknown"],
    ["the same number twice", `${FROM}\n${FROM}`, "known"],
  ])("refuses %s, and repeats none of it", (_name, text, sentTo) => {
    const { error } = parseNumbers(text, sentTo);
    expect(error).toBeTruthy();
    expect(error).not.toContain("5550301");
  });
});

const CLEAR = { key_missing: false, from_is_hone: false, to_is_not_hone: false, used: false, on_file: false, held: false };
function fake(before: Partial<typeof CLEAR>, after: Partial<typeof CLEAR> = { used: true, on_file: true }, answer = "recorded") {
  const calls: Array<{ sql: string; values?: unknown[] }> = [];
  let wrote = false;
  const query = async (sql: string, values?: unknown[]) => {
    calls.push({ sql, values });
    if (sql.includes("record_sms_keyword")) {
      wrote = true;
      return { rows: [{ recorded: answer }] };
    }
    return { rows: sql.includes("key_missing") ? [{ ...CLEAR, ...(wrote ? after : before) }] : [] };
  };
  return { calls, client: { query }, writes: () => calls.filter((c) => c.sql.includes("record_sms_keyword")) };
}
const ask = (mode: string, to: string | null = TO) => ({ mode, sid: SID, sentTo: to ? "known" : "unknown", from: FROM, to });

describe("the run", () => {
  it("a dry run opens a read-only transaction and never calls the writer", async () => {
    const f = fake({});
    expect(await runRecord(f.client, ask("dry-run"), hashed)).toBe("would_record");
    expect(f.calls[0]!.sql).toBe("begin read only");
    expect(f.writes()).toEqual([]);
  });
  it.each([TO, null])("--apply records one STOP with the application's own hashes (To %s)", async (to) => {
    const f = fake({});
    expect(await runRecord(f.client, ask("apply", to), hashed)).toBe("recorded");
    expect(f.calls[0]!.sql).toBe("begin isolation level read committed");
    expect(f.writes()).toEqual([
      {
        sql: "select public.record_sms_keyword($1, $2, 'stop', $3, $4::jsonb, $5, $6::text[]) as recorded",
        values: [to, FROM, SID, JSON.stringify(hashed.p_phone_hashes), "k1", ["k1"]],
      },
    ]);
    expect(f.calls.at(-1)!.sql).toBe("commit");
  });
  it.each<[string, Partial<typeof CLEAR>]>([
    ["duplicate", { used: true, on_file: true }],
    ["refused_id_used_for_something_else", { used: true }],
    ["refused_a_key_is_missing", { key_missing: true }],
    ["refused_from_is_a_hone_number", { from_is_hone: true }],
    ["refused_to_is_not_a_hone_number", { to_is_not_hone: true }],
    ["refused_waits_for_a_signed_retry", { held: true }],
  ])("--apply answers %s without writing", async (result, state) => {
    const f = fake(state);
    expect(await runRecord(f.client, ask("apply"), hashed)).toBe(result);
    expect(f.writes()).toEqual([]);
    expect(succeeded(result)).toBe(result === "duplicate");
  });
  it("rolls back and fails when the ledger does not show the STOP afterwards", async () => {
    for (const after of [{ used: true }, {}]) {
      const f = fake({}, after);
      await expect(runRecord(f.client, ask("apply"), hashed)).rejects.toThrow("not in the ledger");
      expect(f.calls.at(-1)!.sql).toBe("rollback");
    }
  });
});

describe("the command itself", () => {
  const start = (env: Record<string, string>, input = `${FROM}\n${TO}\n`, args = ["--apply"], preload = "") => {
    const r = spawnSync(process.execPath, ["--import", `data:text/javascript,${encodeURIComponent(preload)}`, "scripts/sms-record-stop.mjs", "--message-sid", SID, "--sent-to", "known", ...args], {
      encoding: "utf8",
      input,
      env: { PATH: process.env.PATH ?? "", HONE_OPS_DB_URL: "postgres://nobody:secretword@127.0.0.1:1/none", ...env } as unknown as NodeJS.ProcessEnv,
    });
    return { code: r.status, out: r.stdout + r.stderr, printed: r.stdout };
  };
  const SECRETS = [FROM.slice(2), TO.slice(2), KEY, hashed.p_phone_hashes[0]!.hash, "secretword"];
  it.each<[string, Record<string, string>, string | undefined, RegExp]>([
    ["no keys", {}, undefined, /no usable phone hash keys: keyring_missing/],
    ["a published test key", { ...KEYS, SMS_PHONE_HASH_KEYS: JSON.stringify({ k1: Buffer.alloc(32, 0x11).toString("base64") }) }, undefined, /test_key_refused/],
    ["an unreadable number", KEYS, `${FROM}\n604-555-0100\n`, /exactly two lines/],
    ["a database that does not answer", KEYS, undefined, /^failed \(ECONNREFUSED\)/m],
  ])("with %s it fails and prints no number, hash, key or URL", (_name, env, input, said) => {
    const { code, out } = start(env, input);
    expect(code).toBe(1);
    expect(out).toMatch(said);
    for (const secret of SECRETS) expect(out).not.toContain(secret);
  });
  it("refuses numbers typed at a terminal, before it reads any", () => {
    const { code, out } = start(KEYS, undefined, [], 'Object.defineProperty(process.stdin, "isTTY", { value: true })');
    expect(code).toBe(1);
    expect(out).toMatch(/^refused: pipe the numbers in/);
  });
  it.each([
    ["known to be on file", { used: true, on_file: true }, 0, "duplicate"],
    ["refused", { from_is_hone: true }, 1, "refused_from_is_a_hone_number"],
  ])("a STOP %s prints the mode and the result word, and nothing else", (_name, state, exit, result) => {
    const answers = `
      import { createRequire } from "node:module";
      const { Client } = createRequire(${JSON.stringify(`${process.cwd()}/package.json`)})("pg");
      Client.prototype.connect = async () => {};
      Client.prototype.end = async () => {};
      Client.prototype.query = async () => ({ rows: [${JSON.stringify({ ...CLEAR, ...state })}] });`;
    const { code, out, printed } = start(KEYS, undefined, [], answers);
    for (const secret of SECRETS) expect(out).not.toContain(secret);
    expect(printed).toBe(`${JSON.stringify({ mode: "dry-run", result })}\n`);
    expect(code).toBe(exit);
  });
  it("the runbook's recording step uses it, and says when the plain SQL may still be used", () => {
    const runbook = readFileSync("docs/runbooks/sms-p0-activation.md", "utf8");
    expect(runbook).toContain('printf \'%s\\n\' "$STOP_FROM" "$STOP_TO" | node scripts/sms-record-stop.mjs --message-sid <MessageSid> --sent-to known --apply');
    expect(runbook).not.toContain("needs a small reviewed tool first");
    for (const result of ["would_record", "refused_from_is_a_hone_number", "refused_to_is_not_a_hone_number", "refused_id_used_for_something_else", "refused_a_key_is_missing", "refused_waits_for_a_signed_retry"]) {
      expect(runbook).toContain(`\`${result}\``);
    }
    expect(USAGE).toContain("Dry run unless --apply");
  });
});
