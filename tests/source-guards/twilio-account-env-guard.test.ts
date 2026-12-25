import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const file = path.join(dir, name);
    return statSync(file).isDirectory() ? walk(file) : /\.(ts|tsx|mjs|js)$/.test(name) ? [file] : [];
  });
const FILES = [...walk("app"), ...walk("lib"), ...walk("components")];
const code = (file: string) => readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const OWNER = path.join("lib", "sms", "twilio-account.ts");
const naming = (pattern: RegExp) => FILES.filter((file) => pattern.test(code(file)));

describe("one module reads the Twilio account settings", () => {
  it("the walk sees the application", () => expect(FILES.length).toBeGreaterThan(500));
  it.each([/TWILIO_ACCOUNT_SID/, /TWILIO_AUTH_TOKEN/, /TWILIO_HONE_/])("%s is named only there", (pattern) => {
    expect(naming(pattern)).toEqual([OWNER]);
  });
  it("that module is server-only and none of the names is public", () => {
    expect(readFileSync(OWNER, "utf8")).toMatch(/^import "server-only";/);
    expect(naming(/NEXT_PUBLIC_[A-Z_]*TWILIO/)).toEqual([]);
  });
  it("names that were replaced are read nowhere, so an old value can open nothing", () => {
    expect(naming(/TWILIO_US_|HONE_SMS_CANADIAN_OWN_NUMBERS|HONE_SMS_PROVISIONING_LIVE|HONE_TWILIO_PRIMARY_PROFILE_SID|HONE_SMS_TOLLFREE_NOTIFICATION_EMAIL/)).toEqual([]);
  });
  it("the production build check never fails for a setting of the commercial account", () => {
    expect(readFileSync("scripts/check-production-env-gates.mjs", "utf8")).not.toContain("TWILIO_HONE_");
  });
});
