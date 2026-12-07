import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { GOOGLE_SIGNIN_FLAG_ENV, LOGIN_CODE_ENTRY_FLAG_ENV } from "@/lib/auth/sign-in-options";

// Both /login sign-in flags are documented where deployment variables live, with their defaults, the build-time read, and the code entry's
// staging-only rule.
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
  it("the code-entry row says off by default, staging only, never production, read at build time", () => {
    const r = row(LOGIN_CODE_ENTRY_FLAG_ENV);
    expect(r).toMatch(/off by default/);
    expect(r).toMatch(/Staging only: never set it on production/);
    expect(r).toMatch(/exact value `true`/);
    expect(r).toMatch(/build time/);
  });
});
