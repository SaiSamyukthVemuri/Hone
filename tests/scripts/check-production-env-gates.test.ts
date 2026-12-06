import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  isNewClientWaitlistDurableEnabled,
  NEW_CLIENT_WAITLIST_DURABLE_SLUGS_ENV,
} from "@/lib/booking/new-client-waitlist";

const REPO_ROOT = path.resolve(__dirname, "../..");
const SCRIPT_PATH = path.resolve(
  REPO_ROOT,
  "scripts/check-production-env-gates.mjs",
);
const SCRIPT_SOURCE = readFileSync(SCRIPT_PATH, "utf8");

const URL_SENTINEL = "URLVAL_must_never_be_printed";
const TOKEN_SENTINEL = "TOKVAL_must_never_be_printed";
const OPS_EMAIL_SENTINEL = "ops-alerts+secret@example.invalid";
const DURABLE_SLUG_SENTINEL = "willowlike-studio-must-never-be-printed";
const DURABLE_SLUG_SENTINEL_2 = "second-studio-must-never-be-printed";
const PRODUCTION_BASELINE = {
  VERCEL_ENV: "production",
  UPSTASH_REDIS_REST_URL: URL_SENTINEL,
  UPSTASH_REDIS_REST_TOKEN: TOKEN_SENTINEL,
  OPS_ALERT_EMAILS: OPS_EMAIL_SENTINEL,
};

function run(env: Record<string, string>) {
  return spawnSync("node", [SCRIPT_PATH], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "", ...env } as unknown as NodeJS.ProcessEnv,
  });
}

describe("check-production-env-gates script (PR #262)", () => {
  it("FAILS a production build when UPSTASH_REDIS_REST_URL is missing", () => {
    const r = run({
      VERCEL_ENV: "production",
      UPSTASH_REDIS_REST_TOKEN: TOKEN_SENTINEL,
    });
    expect(r.status, r.stdout + r.stderr).toBe(1);
    expect(r.stdout + r.stderr).toMatch(/UPSTASH_REDIS_REST_URL/);
    expect(r.stdout + r.stderr).toMatch(/FAIL public-rate-limit-env/);
    expect(r.stdout + r.stderr).not.toContain(TOKEN_SENTINEL);
  });

  it("FAILS a production build when UPSTASH_REDIS_REST_TOKEN is missing", () => {
    const r = run({
      VERCEL_ENV: "production",
      UPSTASH_REDIS_REST_URL: URL_SENTINEL,
    });
    expect(r.status, r.stdout + r.stderr).toBe(1);
    expect(r.stdout + r.stderr).toMatch(/UPSTASH_REDIS_REST_TOKEN/);
    expect(r.stdout + r.stderr).not.toContain(URL_SENTINEL);
  });

  it("FAILS when a required var is present but empty", () => {
    const r = run({
      VERCEL_ENV: "production",
      UPSTASH_REDIS_REST_URL: "",
      UPSTASH_REDIS_REST_TOKEN: TOKEN_SENTINEL,
    });
    expect(r.status, r.stdout + r.stderr).toBe(1);
    expect(r.stdout + r.stderr).toMatch(/UPSTASH_REDIS_REST_URL/);
  });

  it("PASSES a production build when Upstash vars AND OPS_ALERT_EMAILS are present", () => {
    const r = run({
      VERCEL_ENV: "production",
      UPSTASH_REDIS_REST_URL: URL_SENTINEL,
      UPSTASH_REDIS_REST_TOKEN: TOKEN_SENTINEL,
      OPS_ALERT_EMAILS: OPS_EMAIL_SENTINEL,
    });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toMatch(/^PASS public-rate-limit-env/m);
    expect(r.stdout).toMatch(/^PASS ops-alert-delivery-env/m);
  });

  it("never prints env VALUES — only variable NAMES (all-present case)", () => {
    const r = run({
      VERCEL_ENV: "production",
      UPSTASH_REDIS_REST_URL: URL_SENTINEL,
      UPSTASH_REDIS_REST_TOKEN: TOKEN_SENTINEL,
      OPS_ALERT_EMAILS: OPS_EMAIL_SENTINEL,
    });
    const out = r.stdout + r.stderr;
    expect(out).not.toContain(URL_SENTINEL);
    expect(out).not.toContain(TOKEN_SENTINEL);
    expect(out).not.toContain(OPS_EMAIL_SENTINEL);
    expect(out).toMatch(/UPSTASH_REDIS_REST_URL/);
    expect(out).toMatch(/OPS_ALERT_EMAILS/);
  });

  it("FAILS a production build when OPS_ALERT_EMAILS is missing (Upstash present)", () => {
    const r = run({
      VERCEL_ENV: "production",
      UPSTASH_REDIS_REST_URL: URL_SENTINEL,
      UPSTASH_REDIS_REST_TOKEN: TOKEN_SENTINEL,
    });
    expect(r.status, r.stdout + r.stderr).toBe(1);
    expect(r.stdout + r.stderr).toMatch(/FAIL ops-alert-delivery-env/);
    expect(r.stdout + r.stderr).toMatch(/OPS_ALERT_EMAILS/);
    expect(r.stdout).toMatch(/^PASS public-rate-limit-env/m);
  });

  it("FAILS a production build when OPS_ALERT_EMAILS is empty", () => {
    const r = run({
      VERCEL_ENV: "production",
      UPSTASH_REDIS_REST_URL: URL_SENTINEL,
      UPSTASH_REDIS_REST_TOKEN: TOKEN_SENTINEL,
      OPS_ALERT_EMAILS: "",
    });
    expect(r.status, r.stdout + r.stderr).toBe(1);
    expect(r.stdout + r.stderr).toMatch(/FAIL ops-alert-delivery-env/);
  });

  it("FAILS a production build when OPS_ALERT_EMAILS is whitespace/comma-only (zero recipients)", () => {
    const r = run({
      VERCEL_ENV: "production",
      UPSTASH_REDIS_REST_URL: URL_SENTINEL,
      UPSTASH_REDIS_REST_TOKEN: TOKEN_SENTINEL,
      OPS_ALERT_EMAILS: " , ,  ",
    });
    expect(r.status, r.stdout + r.stderr).toBe(1);
    expect(r.stdout + r.stderr).toMatch(/FAIL ops-alert-delivery-env/);
  });

  it("PASSES with a multi-recipient OPS_ALERT_EMAILS and never prints the addresses", () => {
    const r = run({
      VERCEL_ENV: "production",
      UPSTASH_REDIS_REST_URL: URL_SENTINEL,
      UPSTASH_REDIS_REST_TOKEN: TOKEN_SENTINEL,
      OPS_ALERT_EMAILS: `${OPS_EMAIL_SENTINEL}, second-secret@example.invalid`,
    });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toMatch(/^PASS ops-alert-delivery-env/m);
    const out = r.stdout + r.stderr;
    expect(out).not.toContain(OPS_EMAIL_SENTINEL);
    expect(out).not.toContain("second-secret@example.invalid");
  });

  it("does NOT require OPS_ALERT_EMAILS off-production (preview, missing)", () => {
    const r = run({ VERCEL_ENV: "preview" });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toMatch(/^SKIP public-rate-limit-env/m);
    expect(r.stdout + r.stderr).not.toMatch(/FAIL ops-alert-delivery-env/);
  });

  it("still requires Upstash even when OPS_ALERT_EMAILS is set (gates are independent)", () => {
    const r = run({
      VERCEL_ENV: "production",
      OPS_ALERT_EMAILS: OPS_EMAIL_SENTINEL,
    });
    expect(r.status, r.stdout + r.stderr).toBe(1);
    expect(r.stdout + r.stderr).toMatch(/FAIL public-rate-limit-env/);
    expect(r.stdout).toMatch(/^PASS ops-alert-delivery-env/m);
    expect(r.stdout + r.stderr).not.toContain(OPS_EMAIL_SENTINEL);
  });

  it("is a NO-OP when VERCEL_ENV is unset (local / CI build)", () => {
    const r = run({ NODE_ENV: "production" });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toMatch(/^SKIP public-rate-limit-env/m);
  });
});

const VALID_SLUG_SENTINEL = "willowlike-studio-must-never-be-printed";
const PADDED_MIXED_CASE_SENTINEL = "  Willowlike-Studio-UPPER  ";
const UNCONVENTIONAL_SENTINEL = "*";

const BANNED_GATE_CLAIMS = [
  /\benables \d+ studio/i,
  /\bexplicitly enables\b/i,
  /\b\d+ studios? (?:are |is )?(?:now )?(?:enabled|active|activated)\b/i,
  /\bmatched by exact slug equality\b/i,
  /\beach named in full\b/i,
  /\bcannot be a studio slug\b/i,
  /\bmatches no studio\b/i,
  /\bidentifies no studio\b/i,
];

describe("Stage-B durable waitlist activation guard", () => {
  it("PASSES and stays DARK when the allowlist is UNSET in production", () => {
    const r = run(PRODUCTION_BASELINE);
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toMatch(/^PASS stage-b-durable-waitlist-env/m);
    expect(r.stdout).toMatch(/names no studio/);
    expect(r.stdout).toMatch(/stays dark/);
  });

  it.each([
    ["empty string", ""],
    ["whitespace only", "   "],
    ["commas only", ",,,"],
    ["commas and whitespace", " , ,  , "],
  ])("PASSES and stays DARK when present but enabling nobody (%s)", (_label, value) => {
    const r = run({
      ...PRODUCTION_BASELINE,
      NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS: value,
    });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toMatch(/^PASS stage-b-durable-waitlist-env/m);
    expect(r.stdout).toMatch(/names no studio/);
  });

  it("PERMITS activation: one explicitly named studio PASSES a production build", () => {
    const r = run({
      ...PRODUCTION_BASELINE,
      NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS: VALID_SLUG_SENTINEL,
    });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    const out = r.stdout + r.stderr;
    expect(r.stdout).toMatch(/^PASS stage-b-durable-waitlist-env/m);
    expect(out).toMatch(/carries 1 distinct normalised configuration entry\b/);
    expect(out).not.toContain(VALID_SLUG_SENTINEL);
  });

  it("permits several explicitly named studios, reporting only the count", () => {
    const r = run({
      ...PRODUCTION_BASELINE,
      NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS: `${VALID_SLUG_SENTINEL}, ${DURABLE_SLUG_SENTINEL_2}`,
    });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    const out = r.stdout + r.stderr;
    expect(out).toMatch(/carries 2 distinct normalised configuration entries/);
    expect(out).not.toContain(VALID_SLUG_SENTINEL);
    expect(out).not.toContain(DURABLE_SLUG_SENTINEL_2);
  });

  it("reports CONFIGURED ENTRIES and states plainly that it proves no activation", () => {
    const r = run({
      ...PRODUCTION_BASELINE,
      NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS: `${VALID_SLUG_SENTINEL}, ${DURABLE_SLUG_SENTINEL_2}`,
    });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    const out = r.stdout + r.stderr;
    expect(out).toMatch(/carries 2 distinct normalised configuration entries/);
    expect(out).toMatch(/no database access/i);
    expect(out).toMatch(/does not\s+prove any entry identifies a studio/);
    expect(out).toContain("NEW_CLIENT_WAITLIST_STUDIO_SLUGS");
    expect(out).toMatch(/cannot tell whether a named studio.s new-client intake is waitlisted/);
    expect(out).toMatch(/the MOST studios this value could activate/);
    expect(out).toMatch(/not as a\s+count of studios activated/);
  });

  it("NEGATIVE CONTROL: the PASS line may never claim studios are enabled", () => {
    for (const value of [
      VALID_SLUG_SENTINEL,
      `${VALID_SLUG_SENTINEL}, ${DURABLE_SLUG_SENTINEL_2}`,
      `${VALID_SLUG_SENTINEL}, ${VALID_SLUG_SENTINEL.toUpperCase()}`,
    ]) {
      const r = run({
        ...PRODUCTION_BASELINE,
        NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS: value,
      });
      expect(r.status, r.stdout + r.stderr).toBe(0);
      const out = r.stdout + r.stderr;
      for (const banned of BANNED_GATE_CLAIMS) {
        expect(out, `must not claim activation: ${banned}`).not.toMatch(banned);
      }
    }
  });

  it("NEGATIVE CONTROL: no path asserts existence in either direction", () => {
    const long = "a".repeat(65);
    for (const value of [
      undefined,
      "",
      " , , ",
      VALID_SLUG_SENTINEL,
      `${VALID_SLUG_SENTINEL}, ${DURABLE_SLUG_SENTINEL_2}`,
      UNCONVENTIONAL_SENTINEL,
      long,
      `${VALID_SLUG_SENTINEL}, ${UNCONVENTIONAL_SENTINEL}`,
    ]) {
      const env: Record<string, string> = { ...PRODUCTION_BASELINE };
      if (value !== undefined) env.NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS = value;
      const r = run(env);
      expect(r.status, `${value}: ${r.stdout}${r.stderr}`).toBe(0);
      const out = r.stdout + r.stderr;
      for (const banned of BANNED_GATE_CLAIMS) {
        expect(out, `${JSON.stringify(value)} must not say: ${banned}`).not.toMatch(banned);
      }
    }
  });

  it("still makes the PROVEN studio-level claim on the dark path", () => {
    const r = run(PRODUCTION_BASELINE);
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toMatch(/names no studio/);
    expect(r.stdout).toMatch(/stays dark/);
    expect(r.stdout).toMatch(/every studio\s+remains on the WAIT-01 commit point/);
    expect(r.stdout).not.toMatch(/CONFIG SHAPE ONLY/);
  });

  it("normalises case and padding exactly as the runtime does, and still passes", () => {
    const r = run({
      ...PRODUCTION_BASELINE,
      NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS: PADDED_MIXED_CASE_SENTINEL,
    });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout + r.stderr).toMatch(/carries 1 distinct normalised configuration entry\b/);
  });

  it.each([
    ["a bare wildcard", "*"],
    ["a SQL-style wildcard", "%"],
    ["a regex-style catch-all", ".*"],
    ["an embedded space", "willow electrolysis"],
    ["a leading hyphen", "-willow-electrolysis"],
    ["a trailing hyphen", "willow-electrolysis-"],
    ["an underscore", "willow_electrolysis"],
    ["a URL rather than a slug", "https://hone.care/book/willow"],
    ["a slug over 64 characters", "a".repeat(65)],
    ["a quoted slug", '"willow-electrolysis"'],
  ])("WARNS but does NOT fail a production build on %s", (_label, value) => {
    const r = run({
      ...PRODUCTION_BASELINE,
      NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS: value,
    });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    const out = r.stdout + r.stderr;
    expect(out).toMatch(/^WARN stage-b-durable-waitlist-env/m);
    expect(out).not.toMatch(/FAIL stage-b-durable-waitlist-env/);
    expect(out).toContain("NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS");
    expect(out).not.toContain(value);
    expect(out).not.toMatch(/matches no studio|cannot be a studio slug|identifies no studio/i);
  });

  it("a 65-character lowercase slug does NOT fail the build", () => {
    const long = "a".repeat(65);
    const r = run({
      ...PRODUCTION_BASELINE,
      NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS: long,
    });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    const out = r.stdout + r.stderr;
    expect(out).toMatch(/carries 1 distinct normalised configuration entry\b/);
    expect(out).toMatch(/^WARN stage-b-durable-waitlist-env/m);
    expect(out).toMatch(/no shape or length check/);
    expect(out).not.toContain(long);
  });

  it("WARNS on a partly-unconventional list without failing, counting over supplied", () => {
    const r = run({
      ...PRODUCTION_BASELINE,
      NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS: `${VALID_SLUG_SENTINEL}, not a slug`,
    });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    const out = r.stdout + r.stderr;
    expect(out).toMatch(/1 of 2 configured entries falls outside the slug convention/);
    expect(out).not.toContain(VALID_SLUG_SENTINEL);
    expect(out).not.toContain("not a slug");
  });

  it("never prints a slug on ANY path — pass, warn, or dark", () => {
    for (const value of [undefined, VALID_SLUG_SENTINEL, "*", `${VALID_SLUG_SENTINEL},*`]) {
      const env: Record<string, string> = { ...PRODUCTION_BASELINE };
      if (value !== undefined) env.NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS = value;
      const r = run(env);
      const out = r.stdout + r.stderr;
      expect(out, String(value)).not.toContain(VALID_SLUG_SENTINEL);
      expect(out).toContain("NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS");
    }
  });

  const DUP_A = "studio-alpha-must-never-be-printed";
  const DUP_A_MIXED_CASE = "Studio-Alpha-Must-Never-Be-Printed";
  const DUP_B = "studio-beta-must-never-be-printed";

  it("counts UNIQUE normalised slugs: the same slug in two cases is ONE studio", () => {
    const r = run({
      ...PRODUCTION_BASELINE,
      NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS: `${DUP_A}, ${DUP_A_MIXED_CASE}`,
    });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    const out = r.stdout + r.stderr;
    expect(out).toMatch(/carries 1 distinct normalised configuration entry\b/);
    expect(out).toMatch(/2 entries supplied; 1 duplicate normalised away/);
    expect(out).not.toContain(DUP_A);
    expect(out).not.toContain(DUP_A_MIXED_CASE);
  });

  it("collapses a longer duplicate run to one studio", () => {
    const r = run({
      ...PRODUCTION_BASELINE,
      NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS: `${DUP_A}, ${DUP_A}, ${DUP_A_MIXED_CASE}`,
    });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toMatch(/carries 1 distinct normalised configuration entry\b/);
    expect(r.stdout).toMatch(/3 entries supplied; 2 duplicate normalised away/);
  });

  it("says nothing about duplicates when there are none", () => {
    const r = run({
      ...PRODUCTION_BASELINE,
      NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS: `${DUP_A}, ${DUP_B}`,
    });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toMatch(/carries 2 distinct normalised configuration entries/);
    expect(r.stdout).not.toMatch(/duplicate/);
  });

  it("a duplicate CANNOT hide an unconventional entry between its copies", () => {
    const r = run({
      ...PRODUCTION_BASELINE,
      NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS: `${DUP_A}, bad slug, ${DUP_A}`,
    });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    const out = r.stdout + r.stderr;
    expect(out).toMatch(/1 of 3 configured entries falls outside the slug convention/);
    expect(out).not.toContain(DUP_A);
    expect(out).not.toContain("bad slug");
  });

  it("does NOT fail a PREVIEW deploy, even with an unconventional allowlist", () => {
    const r = run({
      VERCEL_ENV: "preview",
      NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS: UNCONVENTIONAL_SENTINEL,
    });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout + r.stderr).not.toMatch(/FAIL stage-b-durable-waitlist-env/);
  });

  it("does NOT fail a LOCAL/CI build with the allowlist populated", () => {
    const r = run({
      NODE_ENV: "production",
      NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS: DURABLE_SLUG_SENTINEL,
    });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout + r.stderr).not.toMatch(/FAIL stage-b-durable-waitlist-env/);
  });

  it("is INDEPENDENT of the other gates in both directions", () => {
    const onlyWaitlist = run({
      ...PRODUCTION_BASELINE,
      NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS: UNCONVENTIONAL_SENTINEL,
    });
    expect(onlyWaitlist.status, onlyWaitlist.stdout + onlyWaitlist.stderr).toBe(0);
    expect(onlyWaitlist.stdout).toMatch(/^WARN stage-b-durable-waitlist-env/m);
    expect(onlyWaitlist.stdout).toMatch(/^PASS public-rate-limit-env/m);
    expect(onlyWaitlist.stdout).toMatch(/^PASS ops-alert-delivery-env/m);

    const onlyUpstash = run({
      VERCEL_ENV: "production",
      OPS_ALERT_EMAILS: OPS_EMAIL_SENTINEL,
      NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS: VALID_SLUG_SENTINEL,
    });
    expect(onlyUpstash.status).toBe(1);
    expect(onlyUpstash.stdout + onlyUpstash.stderr).toMatch(/FAIL public-rate-limit-env/);
    expect(onlyUpstash.stdout).toMatch(/^PASS stage-b-durable-waitlist-env/m);
    expect(onlyUpstash.stdout + onlyUpstash.stderr).not.toContain(VALID_SLUG_SENTINEL);
  });
});

describe("gate and runtime normalise the allowlist identically", () => {
  const A = "studio-alpha-parity";
  const B = "studio-beta-parity";

  function gateConfiguredCount(value: string): number {
    const r = run({
      ...PRODUCTION_BASELINE,
      NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS: value,
    });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    if (/names no studio/.test(r.stdout)) return 0;
    const m = r.stdout.match(/carries (\d+) distinct normalised configuration entr(?:y|ies)/);
    expect(m, r.stdout).toBeTruthy();
    return Number((m as RegExpMatchArray)[1]);
  }

  function runtimeEnabledCount(value: string, candidates: string[]): number {
    const original = process.env[NEW_CLIENT_WAITLIST_DURABLE_SLUGS_ENV];
    process.env[NEW_CLIENT_WAITLIST_DURABLE_SLUGS_ENV] = value;
    try {
      return candidates.filter((slug) => isNewClientWaitlistDurableEnabled(slug))
        .length;
    } finally {
      if (original === undefined) delete process.env[NEW_CLIENT_WAITLIST_DURABLE_SLUGS_ENV];
      else process.env[NEW_CLIENT_WAITLIST_DURABLE_SLUGS_ENV] = original;
    }
  }

  it.each([
    ["the P2 case: same slug, two cases", `${A}, ${A.toUpperCase()}`, [A, B], 1],
    ["a longer duplicate run", `${A}, ${A}, ${A.toUpperCase()}`, [A, B], 1],
    ["two genuinely distinct studios", `${A}, ${B}`, [A, B], 2],
    ["padding and stray separators", ` ${A} , , ${B} ,`, [A, B], 2],
    ["mixed case with padding, duplicated", `  ${A.toUpperCase()}  ,${A}`, [A, B], 1],
    ["empty", "", [A, B], 0],
    ["comma and whitespace only", " , ,  , ", [A, B], 0],
  ])("agrees on %s", (_label, value, candidates, expected) => {
    const gate = gateConfiguredCount(value as string);
    const runtime = runtimeEnabledCount(value as string, candidates as string[]);
    expect(gate, `gate count for ${JSON.stringify(value)}`).toBe(expected);
    expect(runtime, `runtime count for ${JSON.stringify(value)}`).toBe(expected);
    expect(gate).toBe(runtime);
  });

  it("agrees that no unlisted studio is enabled (no global enable crept in)", () => {
    expect(runtimeEnabledCount(`${A}, ${A.toUpperCase()}`, ["some-other-studio"])).toBe(0);
  });

  it.each([
    ["a wildcard-looking literal", "*", ["*", A], 1],
    ["a 65-character slug", "a".repeat(65), ["a".repeat(65), A], 1],
    ["an unconventional entry beside a conventional one", `*, ${A}`, ["*", A], 2],
  ])("agrees on %s, which the gate no longer filters out", (_label, value, candidates, expected) => {
    const gate = gateConfiguredCount(value as string);
    const runtime = runtimeEnabledCount(value as string, candidates as string[]);
    expect(gate, `gate count for ${JSON.stringify(value)}`).toBe(expected);
    expect(runtime, `runtime count for ${JSON.stringify(value)}`).toBe(expected);
    expect(gate).toBe(runtime);
  });

  it("a wildcard-looking value enables only a studio literally named that", () => {
    expect(runtimeEnabledCount("*", ["*"])).toBe(1);
    expect(runtimeEnabledCount("*", [A, B, "willow-electrolysis"])).toBe(0);
    expect(runtimeEnabledCount("%", [A, B])).toBe(0);
    expect(runtimeEnabledCount(".*", [A, B])).toBe(0);
    for (const global of ["*", "all", "true", "1", "ALL", "%"]) {
      expect(runtimeEnabledCount(global, [A, B]), `${global} must enable nobody`).toBe(0);
    }
  });
});

describe("GATE 4 CONTRACT is stated verbatim in the script", () => {
  const CONTRACT: Record<string, string> = {
    "1 role": "Gate 4 is report-only.",
    "2 failure authority":
      "It does not fail the build solely because of\n *      NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS.",
    "3 existence limit":
      "The report does not prove a configured entry names an existing studio.",
    "4 activation limit": "The report does not prove that a studio is activated.",
    "5 runtime authority": "Runtime exact-membership is the activation control.",
    "6 wildcard law":
      "Configured values are literal; there is no wildcard or global-enable\n *      interpretation.",
    "7 dark law":
      "An empty normalized durable allowlist leaves every studio on the\n *      non-durable path.",
    "8 skip law":
      "The production-only configuration report is skipped outside production,\n *      while runtime membership still applies.",
    "9 admission prerequisite":
      "Naming a studio in NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS activates\n *      nothing unless that studio is also named in\n *      NEW_CLIENT_WAITLIST_STUDIO_SLUGS.",
  };

  it("carries all eight sentences, verbatim, in one authored block", () => {
    expect(SCRIPT_SOURCE).toContain("GATE 4 CONTRACT");
    for (const [name, sentence] of Object.entries(CONTRACT)) {
      expect(SCRIPT_SOURCE, `contract sentence missing: ${name}`).toContain(sentence);
    }
  });

  it("each pinned sentence has an executable proof, and the proofs hold", () => {
    for (const value of ["", " , , ", VALID_SLUG_SENTINEL, "*", "a".repeat(65)]) {
      const r = run({
        ...PRODUCTION_BASELINE,
        NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS: value,
      });
      expect(r.status, `${JSON.stringify(value)}: ${r.stdout}${r.stderr}`).toBe(0);
    }
    const populated = run({
      ...PRODUCTION_BASELINE,
      NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS: VALID_SLUG_SENTINEL,
    });
    const out = populated.stdout + populated.stderr;
    expect(out).toMatch(/does not\s+prove any entry identifies a studio/);
    expect(out).toMatch(/not as a\s+count of studios activated/);
    expect(run(PRODUCTION_BASELINE).stdout).toMatch(/names no studio/);
    const skipped = run({ ...PRODUCTION_BASELINE, VERCEL_ENV: "preview" });
    expect(skipped.status).toBe(0);
    expect(skipped.stdout).toMatch(/^SKIP stage-b-durable-waitlist-env/m);
    expect(skipped.stdout).not.toMatch(/^(?:PASS|WARN|FAIL) stage-b-durable-waitlist-env/m);
    expect(skipped.stdout).toContain("Runtime exact-membership");
    expect(skipped.stdout).not.toContain("no check here or anywhere");
  });

  it("the admission prerequisite is real: submit refuses before it reads the durable list", () => {
    const action = readFileSync(
      path.resolve(REPO_ROOT, "app/book/[slug]/waitlist-actions.ts"),
      "utf8",
    );
    const gateCheck = action.indexOf("if (!newClientMayJoinWaitlist(admission))");
    expect(gateCheck, "admission check must exist").toBeGreaterThan(-1);
    expect(action.slice(gateCheck, gateCheck + 160)).toMatch(
      /return \{ ok: false, error: NEW_CLIENT_WAITLIST_SUBMIT_FAILED \};/,
    );
    const commit = action.indexOf("return submitToDurableWaitlist(");
    expect(commit, "the durable commit must exist").toBeGreaterThan(-1);
    expect(gateCheck).toBeLessThan(commit);
    expect(action).not.toMatch(/isNewClientWaitlistDurableEnabled\s*\(/);
    const lib = readFileSync(
      path.resolve(REPO_ROOT, "lib/booking/new-client-waitlist.ts"),
      "utf8",
    );
    expect(lib).toContain('NEW_CLIENT_WAITLIST_SLUGS_ENV = "NEW_CLIENT_WAITLIST_STUDIO_SLUGS"');
    expect(lib).toContain('"NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS"');
  });

  // 5, 6 are runtime properties and are proved in
  // tests/lib/booking/new-client-waitlist-flag.test.ts and in the parity block
  // above; pinned here only as the operator-facing words.
});

describe("check-production-env-gates contract is pinned in source", () => {
  it("keys production on VERCEL_ENV, NOT NODE_ENV", () => {
    expect(SCRIPT_SOURCE).toMatch(/VERCEL_ENV\s*===\s*"production"/);
    expect(SCRIPT_SOURCE).not.toMatch(/NODE_ENV\s*===\s*["']production["']/);
  });

  it("requires both Upstash vars by name", () => {
    expect(SCRIPT_SOURCE).toContain("UPSTASH_REDIS_REST_URL");
    expect(SCRIPT_SOURCE).toContain("UPSTASH_REDIS_REST_TOKEN");
  });

  it("has NO fail-open bypass env (a bypass would re-enable the silent prod fail-open)", () => {
    expect(SCRIPT_SOURCE).not.toMatch(/process\.env\.\w*(BYPASS|ALLOW)\w*/i);
  });

  it("requires OPS_ALERT_EMAILS by name with its own gate label (PR #291)", () => {
    expect(SCRIPT_SOURCE).toContain("OPS_ALERT_EMAILS");
    expect(SCRIPT_SOURCE).toMatch(/ops-alert-delivery-env/);
    expect(SCRIPT_SOURCE).toMatch(/opsAlertRecipientCount/);
  });

  it("does NOT send email or add an external alert provider (env-presence gate only)", () => {
    expect(SCRIPT_SOURCE).not.toMatch(/resend|nodemailer|sendEmail|fetch\(|import\s+/i);
    expect(SCRIPT_SOURCE).not.toMatch(/SLACK|PAGERDUTY|OPSGENIE|WEBHOOK_URL|DISCORD/i);
  });

  it("names the durable waitlist var and gives it its own gate label", () => {
    expect(SCRIPT_SOURCE).toContain("NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS");
    expect(SCRIPT_SOURCE).toMatch(/stage-b-durable-waitlist-env/);
    expect(SCRIPT_SOURCE).toMatch(/durableWaitlistActivation/);
    expect(SCRIPT_SOURCE).not.toMatch(/stage-a-durable-waitlist-env/);
  });

  it("the activation guard is PRODUCTION-ONLY and has NO per-studio exception", () => {
    const afterGuard = SCRIPT_SOURCE.slice(SCRIPT_SOURCE.indexOf("function main()"));
    expect(afterGuard).toContain("stage-b-durable-waitlist-env");
    expect(SCRIPT_SOURCE.toLowerCase()).not.toContain("willow");
  });

  it("mirrors the ONE studio-slug shape the application enforces on write", () => {
    const slugRe = (src: string) =>
      src.match(/\/\^\[a-z0-9\]\(\?:\[a-z0-9-\]\{0,62\}\[a-z0-9\]\)\?\$\//)?.[0];
    const gate = slugRe(SCRIPT_SOURCE);
    expect(gate, "gate must carry the slug shape").toBeTruthy();
    for (const rel of [
      "app/(app)/settings/booking/actions.ts",
      "lib/studios/new-studio.ts",
    ]) {
      const src = readFileSync(path.resolve(REPO_ROOT, rel), "utf8");
      expect(slugRe(src), `${rel} must define the same SLUG_RE`).toBe(gate);
    }
  });

  it("counts UNIQUE slugs the way the runtime does — a Set, not an array length", () => {
    expect(SCRIPT_SOURCE).toMatch(/const configured = new Set\(\)/);
    expect(SCRIPT_SOURCE).toMatch(/configured: configured\.size/);
    expect(SCRIPT_SOURCE).not.toMatch(/configured: \w+\.length/);
    expect(SCRIPT_SOURCE).toMatch(/for \(const entry of supplied\)/);
    expect(SCRIPT_SOURCE).toMatch(/supplied: supplied\.length/);
    expect(SCRIPT_SOURCE).toMatch(/configured\.add\(entry\);\s*\n\s*if \(!MODERN_WRITER_SLUG_RE/);
  });

  it("has NO escape hatch for the activation guard specifically", () => {
    expect(SCRIPT_SOURCE).not.toMatch(/SKIP_WAITLIST|WAITLIST_BYPASS|ALLOW_DURABLE|FORCE_DURABLE/i);
    expect(
      [...SCRIPT_SOURCE.matchAll(/durableWaitlistActivation\(\)/g)],
    ).toHaveLength(2);
  });

  it("does NOT touch Stripe / live-payment gates", () => {
    expect(SCRIPT_SOURCE).not.toMatch(/STRIPE|paymentIntents|charges\.|refunds\.|checkout\.sessions|LIVE_MODE/i);
  });
});
