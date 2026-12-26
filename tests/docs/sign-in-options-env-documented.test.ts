import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { GOOGLE_SIGNIN_FLAG_ENV, LOGIN_CODE_ENTRY_FLAG_ENV } from "@/lib/auth/sign-in-options";
import { SIGN_IN_BROWSER_SECRET_ENV } from "@/lib/auth/sign-in-browser";
const read = (f: string) => readFileSync(path.resolve(__dirname, "../..", f), "utf8");
const ENV_EXAMPLE = read(".env.local.example");
const DEPLOY = read("docs/10_DEPLOYMENT_AND_ENV.md");
const row = (name: string) => DEPLOY.split("\n").find((l) => l.startsWith(`| \`${name}\` |`)) ?? "";
describe("sign-in option flags are documented", () => {
  it.each([GOOGLE_SIGNIN_FLAG_ENV, LOGIN_CODE_ENTRY_FLAG_ENV])("%s is in .env.local.example, unset", (name) => {
    expect(ENV_EXAMPLE).toMatch(new RegExp(`^${name}=$`, "m"));
  });
  it("the Google flag's row says on by default, only \"false\" hides it, read at build time", () => {
    const r = row(GOOGLE_SIGNIN_FLAG_ENV);
    expect(r).toMatch(/on by default/);
    expect(r).toMatch(/exact value `false`/);
    expect(r).toMatch(/build time/);
  });
  it("the code-entry row says off by default, allowed on production, independent of the magic link, read at build time", () => {
    const r = row(LOGIN_CODE_ENTRY_FLAG_ENV);
    expect(r).toMatch(/off by default/);
    expect(r).toMatch(/Allowed on production/);
    expect(r).toMatch(/exact value `true`/);
    expect(r).toMatch(/magic link does not depend on it/);
    expect(r).toMatch(/build time/);
  });
  it("the sign-in browser cookie secret is in .env.local.example and its row says it must differ from the appointment secret", () => {
    expect(ENV_EXAMPLE).toMatch(new RegExp(`^${SIGN_IN_BROWSER_SECRET_ENV}=`, "m"));
    const r = row(SIGN_IN_BROWSER_SECRET_ENV);
    expect(r).toMatch(/at least 32 bytes/);
    expect(r).toMatch(/APPOINTMENT_SIGNING_SECRET/);
    expect(r).toMatch(/sign-in still works/i);
  });
});
