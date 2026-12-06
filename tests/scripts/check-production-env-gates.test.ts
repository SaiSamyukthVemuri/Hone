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
const VALID_SLUG_SENTINEL = "willowlike-studio-must-never-be-printed";
const DURABLE_SLUG_SENTINEL_2 = "second-studio-must-never-be-printed";
const DUP_A = "studio-alpha-must-never-be-printed";
const DUP_A_MIXED_CASE = "Studio-Alpha-Must-Never-Be-Printed";
const UNCONVENTIONAL_SENTINEL = "*";
const UPSTASH = {
  VERCEL_ENV: "production",
  UPSTASH_REDIS_REST_URL: URL_SENTINEL,
  UPSTASH_REDIS_REST_TOKEN: TOKEN_SENTINEL,
};
const PRODUCTION_BASELINE = { ...UPSTASH, OPS_ALERT_EMAILS: OPS_EMAIL_SENTINEL };
const PASS_RATE = /^PASS public-rate-limit-env/m;
const PASS_OPS = /^PASS ops-alert-delivery-env/m;
const FAIL_OPS = /FAIL ops-alert-delivery-env/;
const PASS_B = /^PASS stage-b-durable-waitlist-env/m;
const ONE = /carries 1 distinct normalised configuration entry\b/;
const TWO = /carries 2 distinct normalised configuration entries/;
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
type Env = Record<string, string>;
type Expected = {
  status?: number;
  out?: (string | RegExp)[];
  stdout?: RegExp[];
  absent?: (string | RegExp)[];
};
const slugs = (value: string): Env => ({
  ...PRODUCTION_BASELINE,
  NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS: value,
});
function run(env: Env) {
  const r = spawnSync("node", [SCRIPT_PATH], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "", ...env } as unknown as NodeJS.ProcessEnv,
  });
  return { status: r.status, stdout: r.stdout, out: r.stdout + r.stderr };
}
function expectGate(env: Env, { status = 0, out = [], stdout = [], absent = [] }: Expected) {
  const r = run(env);
  expect(r.status, r.out).toBe(status);
  for (const p of out) expect(r.out).toMatch(p);
  for (const p of stdout) expect(r.stdout).toMatch(p);
  for (const p of absent) expect(r.out).not.toMatch(p);
}
describe("check-production-env-gates script (PR #262)", () => {
  it.each<[string, Env, Expected]>([
    [
      "FAILS a production build when UPSTASH_REDIS_REST_URL is missing",
      { VERCEL_ENV: "production", UPSTASH_REDIS_REST_TOKEN: TOKEN_SENTINEL },
      { status: 1, out: [/UPSTASH_REDIS_REST_URL/, /FAIL public-rate-limit-env/], absent: [TOKEN_SENTINEL] },
    ],
    [
      "FAILS a production build when UPSTASH_REDIS_REST_TOKEN is missing",
      { VERCEL_ENV: "production", UPSTASH_REDIS_REST_URL: URL_SENTINEL },
      { status: 1, out: [/UPSTASH_REDIS_REST_TOKEN/], absent: [URL_SENTINEL] },
    ],
    [
      "FAILS when a required var is present but empty",
      { ...UPSTASH, UPSTASH_REDIS_REST_URL: "" },
      { status: 1, out: [/UPSTASH_REDIS_REST_URL/] },
    ],
    [
      "PASSES with Upstash AND OPS_ALERT_EMAILS, printing only variable NAMES",
      PRODUCTION_BASELINE,
      {
        out: [/UPSTASH_REDIS_REST_URL/, /OPS_ALERT_EMAILS/],
        stdout: [PASS_RATE, PASS_OPS],
        absent: [URL_SENTINEL, TOKEN_SENTINEL, OPS_EMAIL_SENTINEL],
      },
    ],
    [
      "FAILS a production build when OPS_ALERT_EMAILS is missing (Upstash present)",
      UPSTASH,
      { status: 1, out: [FAIL_OPS, /OPS_ALERT_EMAILS/], stdout: [PASS_RATE] },
    ],
    [
      "FAILS when OPS_ALERT_EMAILS is empty",
      { ...UPSTASH, OPS_ALERT_EMAILS: "" },
      { status: 1, out: [FAIL_OPS] },
    ],
    [
      "FAILS when OPS_ALERT_EMAILS is whitespace/comma-only (zero recipients)",
      { ...UPSTASH, OPS_ALERT_EMAILS: " , ,  " },
      { status: 1, out: [FAIL_OPS] },
    ],
    [
      "PASSES with a multi-recipient OPS_ALERT_EMAILS and never prints the addresses",
      { ...UPSTASH, OPS_ALERT_EMAILS: `${OPS_EMAIL_SENTINEL}, second-secret@example.invalid` },
      { stdout: [PASS_OPS], absent: [OPS_EMAIL_SENTINEL, "second-secret@example.invalid"] },
    ],
    [
      "still requires Upstash when OPS_ALERT_EMAILS and the allowlist are set (gates are independent)",
      {
        VERCEL_ENV: "production",
        OPS_ALERT_EMAILS: OPS_EMAIL_SENTINEL,
        NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS: VALID_SLUG_SENTINEL,
      },
      {
        status: 1,
        out: [/FAIL public-rate-limit-env/],
        stdout: [PASS_OPS, PASS_B],
        absent: [OPS_EMAIL_SENTINEL, VALID_SLUG_SENTINEL],
      },
    ],
    [
      "is a NO-OP when VERCEL_ENV is unset (local / CI build), even with the allowlist populated",
      { NODE_ENV: "production", NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS: VALID_SLUG_SENTINEL },
      { stdout: [/^SKIP public-rate-limit-env/m], absent: [/FAIL stage-b-durable-waitlist-env/] },
    ],
    [
      "SKIPS every report off-production: no Upstash, no OPS_ALERT_EMAILS, unconventional allowlist",
      { VERCEL_ENV: "preview", NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS: UNCONVENTIONAL_SENTINEL },
      {
        stdout: [
          /^SKIP public-rate-limit-env/m,
          /^SKIP stage-b-durable-waitlist-env/m,
          /Runtime exact-membership/,
        ],
        absent: [FAIL_OPS, /^(?:PASS|WARN|FAIL) stage-b-durable-waitlist-env/m, "no check here or anywhere"],
      },
    ],
  ])("%s", (_name, env, expected) => expectGate(env, expected));
});
describe("Stage-B durable waitlist activation guard", () => {
  it.each([undefined, "", "   ", ",,,", " , ,  , "])("PASSES and stays DARK when the allowlist enables nobody (%j)", (value) => {
    expectGate(value === undefined ? PRODUCTION_BASELINE : slugs(value), {
      stdout: [PASS_B, /names no studio/, /stays dark/, /every studio\s+remains on the WAIT-01 commit point/],
      absent: [/CONFIG SHAPE ONLY/],
    });
  });
  it.each<[string, Env, Expected]>([
    [
      "PERMITS activation: one explicitly named studio PASSES, reported as configuration only",
      slugs(VALID_SLUG_SENTINEL),
      {
        stdout: [PASS_B],
        out: [ONE, /does not\s+prove any entry identifies a studio/, /not as a\s+count of studios activated/],
        absent: [VALID_SLUG_SENTINEL],
      },
    ],
    [
      "permits several studios, reporting CONFIGURED ENTRIES and stating it proves no activation",
      slugs(`${VALID_SLUG_SENTINEL}, ${DURABLE_SLUG_SENTINEL_2}`),
      {
        out: [
          TWO,
          /no database access/i,
          /does not\s+prove any entry identifies a studio/,
          "NEW_CLIENT_WAITLIST_STUDIO_SLUGS",
          /cannot tell whether a named studio.s new-client intake is waitlisted/,
          /the MOST studios this value could activate/,
          /not as a\s+count of studios activated/,
        ],
        absent: [VALID_SLUG_SENTINEL, DURABLE_SLUG_SENTINEL_2],
      },
    ],
    [
      "WARNS on a partly-unconventional list without failing, counting over supplied",
      slugs(`${VALID_SLUG_SENTINEL}, not a slug`),
      {
        out: [/1 of 2 configured entries falls outside the slug convention/],
        absent: [VALID_SLUG_SENTINEL, "not a slug"],
      },
    ],
    [
      "counts UNIQUE normalised slugs: the same slug in two cases is ONE studio",
      slugs(`${DUP_A}, ${DUP_A_MIXED_CASE}`),
      {
        out: [ONE, /2 entries supplied; 1 duplicate normalised away/],
        absent: [DUP_A, DUP_A_MIXED_CASE],
      },
    ],
    [
      "says nothing about duplicates when there are none",
      slugs(`${DUP_A}, studio-beta-must-never-be-printed`),
      { stdout: [TWO], absent: [/duplicate/] },
    ],
    [
      "a duplicate CANNOT hide an unconventional entry between its copies",
      slugs(`${DUP_A}, bad slug, ${DUP_A}`),
      {
        out: [/1 of 3 configured entries falls outside the slug convention/],
        absent: [DUP_A, "bad slug"],
      },
    ],
  ])("%s", (_name, env, expected) => expectGate(env, expected));
  it.each([
    "*",
    "%",
    ".*",
    "willow electrolysis",
    "-willow-electrolysis",
    "willow-electrolysis-",
    "willow_electrolysis",
    "https://hone.care/book/willow",
    "a".repeat(65),
    '"willow-electrolysis"',
  ])("WARNS but does NOT fail a production build on %j", (value) => {
    expectGate(slugs(value), {
      out: [ONE, /no shape or length check/, "NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS"],
      stdout: [/^WARN stage-b-durable-waitlist-env/m, PASS_RATE, PASS_OPS],
      absent: [/FAIL stage-b-durable-waitlist-env/, value, ...BANNED_GATE_CLAIMS],
    });
  });
  it("NEGATIVE CONTROL: no path claims activation, asserts existence, fails, or prints a slug", () => {
    for (const value of [
      undefined,
      "",
      " , , ",
      VALID_SLUG_SENTINEL,
      `${VALID_SLUG_SENTINEL}, ${DURABLE_SLUG_SENTINEL_2}`,
      `${VALID_SLUG_SENTINEL}, ${VALID_SLUG_SENTINEL.toUpperCase()}`,
      `${VALID_SLUG_SENTINEL}, *`,
      `${VALID_SLUG_SENTINEL},*`,
    ]) {
      const r = run(value === undefined ? PRODUCTION_BASELINE : slugs(value));
      expect(r.status, `${JSON.stringify(value)}: ${r.out}`).toBe(0);
      expect(r.out).toContain("NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS");
      expect(r.out, String(value)).not.toContain(VALID_SLUG_SENTINEL);
      for (const banned of BANNED_GATE_CLAIMS) {
        expect(r.out, `${JSON.stringify(value)} must not say: ${banned}`).not.toMatch(banned);
      }
    }
  });
});
describe("gate and runtime normalise the allowlist identically", () => {
  const A = "studio-alpha-parity";
  const B = "studio-beta-parity";
  function gateConfiguredCount(value: string): number {
    const r = run(slugs(value));
    expect(r.status, r.out).toBe(0);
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
  it.each<[string, string, string[], number]>([
    ["the P2 case: same slug, two cases", `${A}, ${A.toUpperCase()}`, [A, B], 1],
    ["a longer duplicate run", `${A}, ${A}, ${A.toUpperCase()}`, [A, B], 1],
    ["two genuinely distinct studios", `${A}, ${B}`, [A, B], 2],
    ["padding and stray separators", ` ${A} , , ${B} ,`, [A, B], 2],
    ["mixed case with padding, duplicated", `  ${A.toUpperCase()}  ,${A}`, [A, B], 1],
    ["empty", "", [A, B], 0],
    ["comma and whitespace only", " , ,  , ", [A, B], 0],
    ["a wildcard-looking literal (not filtered out)", "*", ["*", A], 1],
    ["a 65-character slug (not filtered out)", "a".repeat(65), ["a".repeat(65), A], 1],
    ["an unconventional entry beside a conventional one", `*, ${A}`, ["*", A], 2],
  ])("agrees on %s", (_label, value, candidates, expected) => {
    expect(gateConfiguredCount(value), `gate count for ${JSON.stringify(value)}`).toBe(expected);
    expect(runtimeEnabledCount(value, candidates), `runtime count for ${JSON.stringify(value)}`).toBe(
      expected,
    );
  });
  it("enables only a studio literally listed: no wildcard, no global enable", () => {
    expect(runtimeEnabledCount(`${A}, ${A.toUpperCase()}`, ["some-other-studio"])).toBe(0);
    expect(runtimeEnabledCount(".*", [A, B])).toBe(0);
    for (const global of ["*", "all", "true", "1", "ALL", "%"]) {
      expect(runtimeEnabledCount(global, [A, B]), `${global} must enable nobody`).toBe(0);
    }
  });
});
const CONTRACT = [
  "Gate 4 is report-only.",
  "It does not fail the build solely because of\n *      NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS.",
  "The report does not prove a configured entry names an existing studio.",
  "The report does not prove that a studio is activated.",
  "Runtime exact-membership is the activation control.",
  "Configured values are literal; there is no wildcard or global-enable\n *      interpretation.",
  "An empty normalized durable allowlist leaves every studio on the\n *      non-durable path.",
  "The production-only configuration report is skipped outside production,\n *      while runtime membership still applies.",
  "Naming a studio in NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS activates\n *      nothing unless that studio is also named in\n *      NEW_CLIENT_WAITLIST_STUDIO_SLUGS.",
];
describe("check-production-env-gates contract is pinned in source", () => {
  it("states the GATE 4 CONTRACT verbatim, keys on VERCEL_ENV, names every gated var, counts with a Set", () => {
    expect(SCRIPT_SOURCE).toContain("GATE 4 CONTRACT");
    for (const sentence of CONTRACT) {
      expect(SCRIPT_SOURCE, `contract sentence missing: ${sentence}`).toContain(sentence);
    }
    for (const pinned of [
      /VERCEL_ENV\s*===\s*"production"/,
      "UPSTASH_REDIS_REST_URL",
      "UPSTASH_REDIS_REST_TOKEN",
      "OPS_ALERT_EMAILS",
      "ops-alert-delivery-env",
      "opsAlertRecipientCount",
      /const configured = new Set\(\)/,
      /configured: configured\.size/,
      /for \(const entry of supplied\)/,
      /supplied: supplied\.length/,
      /configured\.add\(entry\);\s*\n\s*if \(!MODERN_WRITER_SLUG_RE/,
    ]) {
      expect(SCRIPT_SOURCE, String(pinned)).toMatch(pinned);
    }
    const afterGuard = SCRIPT_SOURCE.slice(SCRIPT_SOURCE.indexOf("function main()"));
    expect(afterGuard).toContain("stage-b-durable-waitlist-env");
    expect([...SCRIPT_SOURCE.matchAll(/durableWaitlistActivation\(\)/g)]).toHaveLength(2);
  });
  it("has no NODE_ENV keying, bypass, mailer, alert provider, per-studio exception or payment code", () => {
    for (const banned of [
      /NODE_ENV\s*===\s*["']production["']/,
      /process\.env\.\w*(BYPASS|ALLOW)\w*/i,
      /resend|nodemailer|sendEmail|fetch\(|import\s+/i,
      /SLACK|PAGERDUTY|OPSGENIE|WEBHOOK_URL|DISCORD/i,
      /stage-a-durable-waitlist-env/,
      /configured: \w+\.length/,
      /SKIP_WAITLIST|WAITLIST_BYPASS|ALLOW_DURABLE|FORCE_DURABLE/i,
      /STRIPE|paymentIntents|charges\.|refunds\.|checkout\.sessions|LIVE_MODE/i,
    ]) {
      expect(SCRIPT_SOURCE, String(banned)).not.toMatch(banned);
    }
    expect(SCRIPT_SOURCE.toLowerCase()).not.toContain("willow");
  });
});
