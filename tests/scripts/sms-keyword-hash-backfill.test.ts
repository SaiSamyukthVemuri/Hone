import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { PHONE_HASH_DOMAIN, ledgerPhoneArgs } from "@/lib/sms/phone-hash";
import { SMS_HASH_TEST_ENV } from "@/tests/stubs/sms-hash-test-env";

// The operator backfill loads the SAME hashing module the app imports (lib/sms/phone-hash-core.ts), so a hash it fills is the hash a later
// lookup computes. Synthetic keys only.

const run = (args: string[], env: Record<string, string | undefined>) =>
  execFileSync(process.execPath, ["scripts/sms-keyword-hash-backfill.mjs", ...args], { env: { PATH: process.env.PATH, ...env } as unknown as NodeJS.ProcessEnv, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

describe("scripts/sms-keyword-hash-backfill.mjs", () => {
  it("--self-check prints the very hashes the app's module computes, under the same prefix", () => {
    const out = JSON.parse(run(["--self-check"], SMS_HASH_TEST_ENV));
    const app = ledgerPhoneArgs("+16475551234", SMS_HASH_TEST_ENV);
    expect(app.ok).toBe(true);
    expect(out.prefix).toBe(PHONE_HASH_DOMAIN);
    expect(out.hashes).toEqual(app.ok && app.args.p_phone_hashes);
    expect(out.active).toBe("k1");
  });
  it("refuses with no key, and never prints a key", () => {
    let message = "";
    try {
      run(["--self-check"], {});
    } catch (e) {
      message = String((e as { stderr?: string }).stderr ?? e);
    }
    expect(message).toContain("keyring refused");
    expect(message).not.toContain(SMS_HASH_TEST_ENV.SMS_PHONE_HASH_KEYS);
  });
  it("needs a database url (from the environment) and who is running it before it touches anything", () => {
    for (const args of [[], ["--ran-by", "someone"]]) {
      expect(() => run(args, SMS_HASH_TEST_ENV)).toThrow();
    }
  });
  it("evaluates its keyring AS production: a published test key is refused in dry-run, --apply and --verify, before any connection", () => {
    for (const mode of [[], ["--apply"], ["--verify"]]) {
      let message = "";
      try {
        // no VERCEL_ENV in the operator's shell; the database is unreachable on purpose, so only the key check can produce this message
        run([...mode, "--ran-by", "x"], { ...SMS_HASH_TEST_ENV, HONE_BACKFILL_DB_URL: "postgres://u:p@127.0.0.1:1/db" });
      } catch (e) {
        message = String((e as { stderr?: string }).stderr ?? e);
      }
      expect(message).toContain("test_key_refused");
      expect(message).not.toContain(SMS_HASH_TEST_ENV.SMS_PHONE_HASH_KEYS);
    }
  });
  it("--self-check alone still accepts the synthetic keys (it only compares the module with the app's)", () => {
    expect(() => run(["--self-check"], SMS_HASH_TEST_ENV)).not.toThrow();
  });
  it("refuses a credential on the command line, in any spelling, before it reads anything, and never echoes it", () => {
    for (const args of [["--db-url", "postgres://u:secretpw@h/db", "--ran-by", "x"], ["--db-url=postgres://u:secretpw@h/db", "--ran-by", "x"], ["--ran-by", "x", "--db-url"]]) {
      let message = "";
      try {
        run(args, { ...SMS_HASH_TEST_ENV, HONE_BACKFILL_DB_URL: "postgres://u:envpw@127.0.0.1:1/db" });
      } catch (e) {
        message = String((e as { stderr?: string }).stderr ?? e);
      }
      expect(message).toContain("HONE_BACKFILL_DB_URL");
      expect(message).toContain("refused");
      expect(message).not.toContain("secretpw");
      expect(message).not.toContain("envpw");
    }
  });
});
