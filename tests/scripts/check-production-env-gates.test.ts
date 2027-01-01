import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { existingAccountsDay, PRIVACY_PUBLISHED_ON } from "@/lib/legal/policy-dates";
import {
  isNewClientWaitlistDurableEnabled,
  NEW_CLIENT_WAITLIST_DURABLE_SLUGS_ENV,
} from "@/lib/booking/new-client-waitlist";

// PR #262: Production public-rate-limit env gate.
//
// scripts/check-production-env-gates.mjs is the deploy-time complement to
// the runtime fail-open in lib/rate-limit/public.ts. On a Vercel
// production build (VERCEL_ENV === "production") it MUST fail when the
// required Upstash vars are missing, so a misconfigured production deploy
// cannot ship with public rate limiting silently disabled. Off-production
// (local / CI / preview) it MUST be a no-op so builds without Upstash
// configured still pass.
//
// The script is driven with an EXPLICIT, controlled env (never a spread of
// process.env): this Mac is production-connected via .env.local, so
// inheriting env could (a) pull real Upstash/secret values into the test
// and (b) make the production-gate cases non-deterministic. We pass only
// PATH (so `node` resolves) plus the exact vars each case needs.

const REPO_ROOT = path.resolve(__dirname, "../..");
const SCRIPT_PATH = path.resolve(
  REPO_ROOT,
  "scripts/check-production-env-gates.mjs",
);
const SCRIPT_SOURCE = readFileSync(SCRIPT_PATH, "utf8");

// Sentinel values: if the gate ever printed an env VALUE these would show
// up in stdout/stderr. The gate must only ever print variable NAMES.
const URL_SENTINEL = "URLVAL_must_never_be_printed";
const TOKEN_SENTINEL = "TOKVAL_must_never_be_printed";
// PR #291: a configured OPS_ALERT_EMAILS address must never be printed either.
const OPS_EMAIL_SENTINEL = "ops-alerts+secret@example.invalid";
// WAIT-02B: a configured studio slug must never be printed either.
// Shaped like a real slug so the case is realistic, and distinctive so a leak
// anywhere in stdout/stderr is unmissable.
const DURABLE_SLUG_SENTINEL = "willowlike-studio-must-never-be-printed";
const DURABLE_SLUG_SENTINEL_2 = "second-studio-must-never-be-printed";
// A synthetic studio id; never printed by the gate.
const SMS_STUDIO_SENTINEL = "5e5e5e5e-0000-4000-8000-00000000c0de";
// The env every production gate needs, so a case can isolate ONE gate.
const PRODUCTION_BASELINE = {
  VERCEL_ENV: "production",
  UPSTASH_REDIS_REST_URL: URL_SENTINEL,
  UPSTASH_REDIS_REST_TOKEN: TOKEN_SENTINEL,
  OPS_ALERT_EMAILS: OPS_EMAIL_SENTINEL,
  HONE_SMS_STUDIO_ALLOWLIST: SMS_STUDIO_SENTINEL,
  TWILIO_FROM_NUMBER: "+16045550177",
  SMS_PHONE_HASH_KEYS: JSON.stringify({ base: Buffer.alloc(32, 0x5c).toString("base64") }),
  SMS_PHONE_HASH_ACTIVE_KEY: "base",
};
const LIVE_PROJECT = "prj_pJUjs6ImP01FBPqrZyiJRpbpJ2mk";
const KAPPA_PROJECT = "prj_9hobrfstLFazRbAr1sGHsfiJLlZl";

function run(env: Record<string, string>) {
  return spawnSync("node", [SCRIPT_PATH], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    // Controlled env only. PATH lets the `node` binary resolve. Cast via
    // unknown because Next augments NodeJS.ProcessEnv to require NODE_ENV;
    // we intentionally pass a minimal partial env (the gate keys on
    // VERCEL_ENV, never NODE_ENV).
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
    // The present var's VALUE must not leak even on the failure path.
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
      ...PRODUCTION_BASELINE,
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
  HONE_SMS_STUDIO_ALLOWLIST: SMS_STUDIO_SENTINEL,
    });
    const out = r.stdout + r.stderr;
    expect(out).not.toContain(URL_SENTINEL);
    expect(out).not.toContain(TOKEN_SENTINEL);
    // A configured alert email address must never be printed.
    expect(out).not.toContain(OPS_EMAIL_SENTINEL);
    // The names themselves are expected to appear.
    expect(out).toMatch(/UPSTASH_REDIS_REST_URL/);
    expect(out).toMatch(/OPS_ALERT_EMAILS/);
  });

  // --- PR #291: critical ops-alert delivery gate ---------------------------

  it("FAILS a production build when OPS_ALERT_EMAILS is missing (Upstash present)", () => {
    const r = run({
      VERCEL_ENV: "production",
      UPSTASH_REDIS_REST_URL: URL_SENTINEL,
      UPSTASH_REDIS_REST_TOKEN: TOKEN_SENTINEL,
    });
    expect(r.status, r.stdout + r.stderr).toBe(1);
    expect(r.stdout + r.stderr).toMatch(/FAIL ops-alert-delivery-env/);
    expect(r.stdout + r.stderr).toMatch(/OPS_ALERT_EMAILS/);
    // Upstash gate still passes independently.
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
      ...PRODUCTION_BASELINE,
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
    // No FAIL for the missing ops-alert var outside production.
    expect(r.stdout + r.stderr).not.toMatch(/FAIL ops-alert-delivery-env/);
  });

  it("still requires Upstash even when OPS_ALERT_EMAILS is set (gates are independent)", () => {
    const r = run({
      VERCEL_ENV: "production",
      OPS_ALERT_EMAILS: OPS_EMAIL_SENTINEL,
  HONE_SMS_STUDIO_ALLOWLIST: SMS_STUDIO_SENTINEL,
    });
    expect(r.status, r.stdout + r.stderr).toBe(1);
    expect(r.stdout + r.stderr).toMatch(/FAIL public-rate-limit-env/);
    // The ops-alert gate itself passes; only Upstash fails here.
    expect(r.stdout).toMatch(/^PASS ops-alert-delivery-env/m);
    expect(r.stdout + r.stderr).not.toContain(OPS_EMAIL_SENTINEL);
  });

  it("is a NO-OP when VERCEL_ENV is unset (local / CI build)", () => {
    // No VERCEL_ENV and no Upstash vars — the local/CI build path. Must
    // not fail, even though `next build` sets NODE_ENV=production.
    const r = run({ NODE_ENV: "production" });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toMatch(/^SKIP public-rate-limit-env/m);
  });
});

// ===========================================================================
// WAIT-02B STAGE B — THE DURABLE WAITLIST ACTIVATION GUARD
// ===========================================================================
//
// Stage A made this gate a BLANKET PROHIBITION: a production build aborted
// while the allowlist named any studio at all. That existed for one reason —
// the public privacy notice did not cover a waitlist prospect, so collecting
// one would have put personal data outside every disclosed category. Stage B1
// ships that disclosure (pinned by
// tests/app/privacy/waitlist-prospect-disclosure.test.ts), so the prohibition
// is gone and this gate is REPORT-ONLY for the durable allowlist: it describes
// the value and cannot fail a build over it.
//
// (A later draft did hard-fail on anything outside the current writer slug
// shape. That was withdrawn: the shape is what today's WRITERS enforce, not the
// domain of studios.slug, which has a UNIQUE constraint and no shape or length
// check — so the gate was stricter than the runtime and would have blocked a
// legitimate activation.)
//
// What must remain true, and is asserted below:
//
//   * unset / empty / whitespace / comma-only  -> zero studios, PASS, dark.
//     This is the state Stage B1 ships to production, and the ONE studio-level
//     claim this script can actually prove — an empty
//     set makes membership false for every slug, with no database needed.
//   * an explicitly named slug                 -> PASS, reported as CONFIGURED
//     NORMALISED ENTRIES. Activation is now possible without a code release,
//     but this script never proves it happened.
//   * anything outside the writer convention   -> WARN, build still succeeds.
//     Never FAIL, and never a claim that no studio matches.
//   * no slug value, of any shape, ever reaches stdout/stderr.
//   * off-production is untouched.
const VALID_SLUG_SENTINEL = "willowlike-studio-must-never-be-printed";
// Held as NAMED CONSTANTS, never inlined at the assignment site. A repository
// guard in tests/app/book/new-client-waitlist-durable-commit.test.ts scans every
// file that names this variable for a string-literal assignment to it, and the
// only one that may exist anywhere is the reserved e2e slug. Test fixtures must
// not weaken that scan by adding literals it has to be taught to ignore.
const PADDED_MIXED_CASE_SENTINEL = "  Willowlike-Studio-UPPER  ";
const UNCONVENTIONAL_SENTINEL = "*";

/**
 * Claims the gate has no evidence for, in EITHER direction.
 *
 * It has no database access and never reads NEW_CLIENT_WAITLIST_STUDIO_SLUGS,
 * so it can say neither that an entry identifies a studio nor that it does not.
 * The first three are the activation over-claim; the last three are its mirror
 * image — asserting non-existence from a shape the database does not enforce.
 */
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
    // Mirrors parseWaitlistSlugs(): these all mean OFF at runtime, so the gate
    // must not fail a deploy over a value that enables no studio, and must not
    // describe it as an activation either.
    const r = run({
      ...PRODUCTION_BASELINE,
      NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS: value,
    });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toMatch(/^PASS stage-b-durable-waitlist-env/m);
    expect(r.stdout).toMatch(/names no studio/);
  });

  // THE STAGE-B CHANGE ITSELF. Under Stage A this exact case aborted the build.
  it("PERMITS activation: one explicitly named studio PASSES a production build", () => {
    const r = run({
      ...PRODUCTION_BASELINE,
      NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS: VALID_SLUG_SENTINEL,
    });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    const out = r.stdout + r.stderr;
    expect(r.stdout).toMatch(/^PASS stage-b-durable-waitlist-env/m);
    expect(out).toMatch(/carries 1 distinct normalised configuration entry\b/);
    // A COUNT is fine. THE SLUG IS NOT, on the pass path just as on the fail path.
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

  // -------------------------------------------------------------------------
  // CODEX (#637). The PASS line said the allowlist "explicitly enables N
  // studio(s) ... each named in full and matched by exact slug equality". This
  // script has NO DATABASE ACCESS. Two facts stand between a well-shaped entry
  // and an activated studio, and it can decide NEITHER:
  //
  //   1. EXISTENCE — "studio-that-never-existed" is perfectly slug-shaped and
  //      names nothing; only a query against studios.slug could tell.
  //   2. ADMISSION — the durable list is subordinate to
  //      NEW_CLIENT_WAITLIST_STUDIO_SLUGS, which this script never reads, so a
  //      real studio named here whose intake gate is off activates nothing.
  //
  // So the number is an UPPER BOUND on activation. Reporting it as studios
  // enabled asserted both facts on evidence the script does not have — the same
  // over-claim, one layer down, that this PR removes from the privacy notice.
  // -------------------------------------------------------------------------
  it("reports CONFIGURED ENTRIES and states plainly that it proves no activation", () => {
    const r = run({
      ...PRODUCTION_BASELINE,
      NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS: `${VALID_SLUG_SENTINEL}, ${DURABLE_SLUG_SENTINEL_2}`,
    });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    const out = r.stdout + r.stderr;
    // Counts ENTRIES, and says so in the units it actually measured.
    expect(out).toMatch(/carries 2 distinct normalised configuration entries/);
    // Names the missing evidence for BOTH unprovable facts, not just one.
    expect(out).toMatch(/no database access/i);
    expect(out).toMatch(/does not\s+prove any entry identifies a studio/);
    expect(out).toContain("NEW_CLIENT_WAITLIST_STUDIO_SLUGS");
    expect(out).toMatch(/cannot tell whether a named studio.s new-client intake is waitlisted/);
    // States the number's real meaning: a ceiling, not a result.
    expect(out).toMatch(/the MOST studios this value could activate/);
    expect(out).toMatch(/not as a\s+count of studios activated/);
  });

  it("NEGATIVE CONTROL: the PASS line may never claim studios are enabled", () => {
    // Across every populated shape, including the ones whose wording is
    // assembled separately (single, plural, duplicate-collapsed).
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

  // Proof 7. The same three phrasings must be absent on EVERY path, including
  // the warning ones — an unconventional entry is exactly where the old code
  // asserted "cannot be a studio slug" and "matches no studio", neither of
  // which this script has the evidence to say.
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

  // The DARK line is the one place a studio-level claim IS proven: an empty set
  // makes slugIsListed() false for every slug that could ever exist, with no
  // database needed. It must keep saying so — weakening it to "no entries"
  // would give away a guarantee the script genuinely holds.
  it("still makes the PROVEN studio-level claim on the dark path", () => {
    const r = run(PRODUCTION_BASELINE);
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toMatch(/names no studio/);
    expect(r.stdout).toMatch(/stays dark/);
    expect(r.stdout).toMatch(/every studio\s+remains on the WAIT-01 commit point/);
    // No shape-only caveat here: there is nothing unproven to caveat.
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

  // ---- unconventional activation config: WARN, never FAIL -----------------
  //
  // CODEX (#637) P2-B. An earlier draft FAILED the build on anything outside
  // the 1–64 lowercase-alnum-hyphen shape, calling it "unusable" and claiming
  // it "matches no studio". That shape is what TODAY'S WRITERS enforce, not the
  // domain of `studios.slug`: migration 0010 adds `slug text` plus a UNIQUE
  // constraint and NO shape or length check, and its name-based backfill
  // appends a 7-character id suffix without truncating. A legacy, backfilled or
  // directly-created row can therefore hold a 65-character slug that
  // slugIsListed() matches exactly — and the gate would have aborted that
  // studio's activation while telling the operator the entry identified none.
  //
  // A build gate must never be STRICTER than the runtime it guards. The shape
  // check survives as a non-blocking WARNING that asserts nothing about
  // existence.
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
    // Not even a WARNED entry is printed: it is still a studio identifier.
    expect(out).not.toContain(value);
    // The warning must not decide existence in EITHER direction.
    expect(out).not.toMatch(/matches no studio|cannot be a studio slug|identifies no studio/i);
  });

  // THE CONCRETE REPRODUCTION Codex gave. Length alone must never block.
  it("a 65-character lowercase slug does NOT fail the build", () => {
    const long = "a".repeat(65);
    const r = run({
      ...PRODUCTION_BASELINE,
      NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS: long,
    });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    const out = r.stdout + r.stderr;
    // It still counts as configured — the runtime would put it in its Set.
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
      // The variable NAME is expected; only values are forbidden.
      expect(out).toContain("NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS");
    }
  });

  // ---- CODEX P2 (#637): DUPLICATES COLLAPSE, EXACTLY AS THE RUNTIME DOES ----
  //
  // The gate first counted the split array while parseWaitlistSlugs() builds a
  // SET, so "studio-a, Studio-A" enabled ONE studio at runtime and was reported
  // as TWO at deploy time. The two normalisers agreed on WHICH studios activate
  // and disagreed on HOW MANY — the count an operator reads to decide whether
  // the config is what they meant.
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
    // The operator typed more than survives normalisation: said plainly, as
    // counts only.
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

  // THE ORDERING PROPERTY. The convention signal is computed per TYPED entry,
  // before any collapsing, so a repeated conventional slug can never absorb an
  // unconventional neighbour and silence the warning.
  it("a duplicate CANNOT hide an unconventional entry between its copies", () => {
    const r = run({
      ...PRODUCTION_BASELINE,
      NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS: `${DUP_A}, bad slug, ${DUP_A}`,
    });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    const out = r.stdout + r.stderr;
    // Counted over SUPPLIED entries — 1 of the 3 typed, not of the 2 unique.
    expect(out).toMatch(/1 of 3 configured entries falls outside the slug convention/);
    expect(out).not.toContain(DUP_A);
    expect(out).not.toContain("bad slug");
  });

  // ---- off-production is untouched -----------------------------------------
  it("does NOT fail a PREVIEW deploy, even with an unconventional allowlist", () => {
    // Preview and the e2e lane legitimately set the reserved slug; neither is
    // a production deploy and neither is validated here.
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
    // An unconventional allowlist WARNS without disturbing anything else, and
    // without failing the build — the durable gate is report-only now.
    const onlyWaitlist = run({
      ...PRODUCTION_BASELINE,
      NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS: UNCONVENTIONAL_SENTINEL,
    });
    expect(onlyWaitlist.status, onlyWaitlist.stdout + onlyWaitlist.stderr).toBe(0);
    expect(onlyWaitlist.stdout).toMatch(/^WARN stage-b-durable-waitlist-env/m);
    expect(onlyWaitlist.stdout).toMatch(/^PASS public-rate-limit-env/m);
    expect(onlyWaitlist.stdout).toMatch(/^PASS ops-alert-delivery-env/m);

    // ...and a VALID activation does not rescue a build that is broken
    // elsewhere. Upstash missing, allowlist well-formed.
    const onlyUpstash = run({
      VERCEL_ENV: "production",
      OPS_ALERT_EMAILS: OPS_EMAIL_SENTINEL,
  HONE_SMS_STUDIO_ALLOWLIST: SMS_STUDIO_SENTINEL,
      NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS: VALID_SLUG_SENTINEL,
    });
    expect(onlyUpstash.status).toBe(1);
    expect(onlyUpstash.stdout + onlyUpstash.stderr).toMatch(/FAIL public-rate-limit-env/);
    expect(onlyUpstash.stdout).toMatch(/^PASS stage-b-durable-waitlist-env/m);
    expect(onlyUpstash.stdout + onlyUpstash.stderr).not.toContain(VALID_SLUG_SENTINEL);
  });
});

// ===========================================================================
// NORMALISATION PARITY: THE BUILD-TIME GATE vs THE RUNTIME
// ===========================================================================
//
// The parser is duplicated on purpose — the gate is a dependency-free build
// script with no module graph, and its own contract test forbids an import. A
// duplicated parser is only safe while something proves the copies agree, and
// Codex P2 (#637) is what happens when nothing does: they agreed on WHICH
// studios activate and disagreed on HOW MANY.
//
// This drives BOTH for the same env value and compares the answers. It is a
// behavioural comparison, not a source comparison: the gate is only reachable
// as a process, and what must match is the answer, not the syntax.
describe("gate and runtime normalise the allowlist identically", () => {
  const A = "studio-alpha-parity";
  const B = "studio-beta-parity";

  /** How many entries the GATE reports for this value, via its PASS line. */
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

  /** How many DISTINCT studios the RUNTIME actually enables for that value. */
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

  // Proof 6, EXTENDED FOR P2-B. The old gate filtered unconventional entries
  // out of its count while parseWaitlistSlugs() kept them, so the two parsers
  // disagreed on exactly the inputs the gate then failed the build over. Now
  // every non-empty entry is configured in both, and parity holds there too.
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

  // Proof 5. A wildcard-looking value is a LITERAL string on both sides. It
  // must never behave as a pattern, and there is no global-enable mode.
  it("a wildcard-looking value enables only a studio literally named that", () => {
    // It matches the literal, and nothing else — not even one other studio.
    expect(runtimeEnabledCount("*", ["*"])).toBe(1);
    expect(runtimeEnabledCount("*", [A, B, "willow-electrolysis"])).toBe(0);
    expect(runtimeEnabledCount("%", [A, B])).toBe(0);
    expect(runtimeEnabledCount(".*", [A, B])).toBe(0);
    // And no value is read as "every studio".
    for (const global of ["*", "all", "true", "1", "ALL", "%"]) {
      expect(runtimeEnabledCount(global, [A, B]), `${global} must enable nobody`).toBe(0);
    }
  });
});

// ---------------------------------------------------------------------------
// THE GATE 4 CONTRACT, PINNED VERBATIM
// ---------------------------------------------------------------------------
//
// These eight sentences are authored in the GATE 4 CONTRACT block of
// scripts/check-production-env-gates.mjs and are what an operator relies on.
// Six review rounds showed that prose describing this gate drifts silently
// while the behaviour below stays correct, so the sentences are pinned as
// TEXT and the behaviour is proved separately by the executable suites above.
//
// This deliberately does NOT try to recognise a false paraphrase. Earlier
// attempts to detect wrong sentences were unsound in both directions — they
// missed "the gate is, in every production build, enforced" and flagged the
// truthful "the report does not, under any circumstances, block activation".
// Rewriting a pinned sentence simply fails, and a human decides.
// ---------------------------------------------------------------------------
describe("GATE 4 CONTRACT is stated verbatim in the script", () => {

  // ANTI-VACUITY. A pin is only worth having if the behaviour it describes is
  // actually true, so each sentence is tied to the executable proof that
  // establishes it. If a pin and its proof ever disagree, the proof wins.
  it("each pinned sentence has an executable proof, and the proofs hold", () => {
    // 1, 2 — report-only: no populated value fails the build.
    for (const value of ["", " , , ", VALID_SLUG_SENTINEL, "*", "a".repeat(65)]) {
      const r = run({
        ...PRODUCTION_BASELINE,
        NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS: value,
      });
      expect(r.status, `${JSON.stringify(value)}: ${r.stdout}${r.stderr}`).toBe(0);
    }
    // 3, 4 — the report claims neither existence nor activation.
    const populated = run({
      ...PRODUCTION_BASELINE,
      NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS: VALID_SLUG_SENTINEL,
    });
    const out = populated.stdout + populated.stderr;
    expect(out).toMatch(/does not\s+prove any entry identifies a studio/);
    expect(out).toMatch(/not as a\s+count of studios activated/);
    // 7 — empty is dark, and says so.
    expect(run(PRODUCTION_BASELINE).stdout).toMatch(/names no studio/);
    // 8 — off-production the report does not run at all.
    const skipped = run({ ...PRODUCTION_BASELINE, VERCEL_ENV: "preview" });
    expect(skipped.status).toBe(0);
    expect(skipped.stdout).toMatch(/^SKIP stage-b-durable-waitlist-env/m);
    expect(skipped.stdout).not.toMatch(/^(?:PASS|WARN|FAIL) stage-b-durable-waitlist-env/m);
    // ...and says the runtime control still applies, rather than denying it.
    expect(skipped.stdout).toContain("Runtime exact-membership");
    expect(skipped.stdout).not.toContain("no check here or anywhere");
  });

  // 9 is a RUNTIME ORDERING property, so its proof lives with the runtime: the
  // submit path must consult admission control BEFORE the durable list, and
  // must return on refusal. Pinned structurally so the sentence cannot outlive
  // the ordering it describes.
  it("the admission prerequisite is real: submit refuses before it reads the durable list", () => {
    const action = readFileSync(
      path.resolve(REPO_ROOT, "app/book/[slug]/waitlist-actions.ts"),
      "utf8",
    );
    // NEW-CLIENT-MODE-01 RETARGET. This pinned the ORDER of two env gates -
    // admission before the durable list - which was the right property while a
    // SECOND switch chose the commit point. That switch is gone: `waitlist` now
    // MEANS durable, so there is no durable branch left to order against, and
    // no way for the two to disagree.
    //
    // What still matters, and is stronger: admission is consulted first, it
    // RETURNS on refusal, and the durable command is the only commit point.
    const gateCheck = action.indexOf("if (!newClientMayJoinWaitlist(admission))");
    expect(gateCheck, "admission check must exist").toBeGreaterThan(-1);
    expect(action.slice(gateCheck, gateCheck + 160)).toMatch(
      /return \{ ok: false, error: NEW_CLIENT_WAITLIST_SUBMIT_FAILED \};/,
    );
    // The refusal precedes every commit path.
    const commit = action.indexOf("return submitToDurableWaitlist(");
    expect(commit, "the durable commit must exist").toBeGreaterThan(-1);
    expect(gateCheck).toBeLessThan(commit);
    // There is NO second commit point to fall out of step with the gate.
    expect(action).not.toMatch(/isNewClientWaitlistDurableEnabled\s*\(/);
    // The env constants still EXIST - the transition bridge reads the first one
    // until cutover - but nothing in the submit path consults either directly.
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
  it("has NO fail-open bypass env (a bypass would re-enable the silent prod fail-open)", () => {
    expect(SCRIPT_SOURCE).not.toMatch(/process\.env\.\w*(BYPASS|ALLOW)\w*/i);
  });

  it("does NOT send email or add an external alert provider (env-presence gate only)", () => {
    // No real send: the gate reads presence only, never imports Resend/email or fetches.
    expect(SCRIPT_SOURCE).not.toMatch(/resend|nodemailer|sendEmail|fetch\(|import\s+/i);
    // No new external alert provider env (Slack / PagerDuty / OpsGenie / webhook URL).
    expect(SCRIPT_SOURCE).not.toMatch(/SLACK|PAGERDUTY|OPSGENIE|WEBHOOK_URL|DISCORD/i);
  });

  it("the activation guard is PRODUCTION-ONLY and has NO per-studio exception", () => {
    // It lives inside main(), after the production early-return, so it cannot
    // fire off-production. And no studio may be carved out of it by name.
    const afterGuard = SCRIPT_SOURCE.slice(SCRIPT_SOURCE.indexOf("function main()"));
    expect(afterGuard).toContain("stage-b-durable-waitlist-env");
    expect(SCRIPT_SOURCE.toLowerCase()).not.toContain("willow");
  });

  it("mirrors the ONE studio-slug shape the application enforces on write", () => {
    // The slug shape lives once in lib/studios/reserved-identity.ts (AUD1878-04, 0436). This build-time check has no
    // module graph to share it through, so it keeps a copy pinned to that one. Each writer must validate with the
    // shared STUDIO_SLUG_RE and must not carry a literal of its own that could drift.
    const SLUG_LITERAL = /\/\^\[a-z0-9\]\(\?:\[a-z0-9-\]\{0,62\}\[a-z0-9\]\)\?\$\//;
    const read = (rel: string) => readFileSync(path.resolve(REPO_ROOT, rel), "utf8");
    const gate = SCRIPT_SOURCE.match(SLUG_LITERAL)?.[0];
    expect(gate, "gate must carry the slug shape").toBeTruthy();
    const shared = read("lib/studios/reserved-identity.ts");
    expect(shared).toContain(`export const STUDIO_SLUG_RE = ${gate};`);
    for (const rel of ["app/(app)/settings/booking/actions.ts", "lib/studios/new-studio.ts"]) {
      const src = read(rel);
      expect(src, `${rel} imports the shared slug shape`).toMatch(
        /import \{[^}]*\bSTUDIO_SLUG_RE\b[^}]*\} from "@\/lib\/studios\/reserved-identity";/,
      );
      expect(src, `${rel} validates with it`).toMatch(/!STUDIO_SLUG_RE\.test\(/);
      expect(src, `${rel} carries no slug literal of its own`).not.toMatch(/\/\^\[a-z0-9\]/);
    }
  });

  // CODEX P2 (#637). The regression shape was `enabled: entries.length` on the
  // split array; the runtime's parseWaitlistSlugs() returns a Set. Pinned at
  // the source as well as behaviourally, so the defect has a name here.
  it("counts UNIQUE slugs the way the runtime does — a Set, not an array length", () => {
    expect(SCRIPT_SOURCE).toMatch(/const configured = new Set\(\)/);
    expect(SCRIPT_SOURCE).toMatch(/configured: configured\.size/);
    expect(SCRIPT_SOURCE).not.toMatch(/configured: \w+\.length/);
    // ...and the convention signal is still computed per SUPPLIED entry,
    // before collapsing.
    expect(SCRIPT_SOURCE).toMatch(/for \(const entry of supplied\)/);
    expect(SCRIPT_SOURCE).toMatch(/supplied: supplied\.length/);
    // EVERY non-empty entry is configured — no filtering, or the count would
    // stop mirroring parseWaitlistSlugs().
    expect(SCRIPT_SOURCE).toMatch(/configured\.add\(entry\);\s*\n\s*if \(!MODERN_WRITER_SLUG_RE/);
  });

  it("has NO escape hatch for the activation guard specifically", () => {
    // The file-wide BYPASS/ALLOW pin above covers process.env.X_BYPASS forms;
    // this closes the shapes that pin would miss for this feature.
    expect(SCRIPT_SOURCE).not.toMatch(/SKIP_WAITLIST|WAITLIST_BYPASS|ALLOW_DURABLE|FORCE_DURABLE/i);
    // Exactly one place decides. No second predicate, and no second call
    // site that could branch differently: the declaration plus the one gate.
    expect(
      [...SCRIPT_SOURCE.matchAll(/durableWaitlistActivation\(\)/g)],
    ).toHaveLength(2);
  });

  it("does NOT touch Stripe / live-payment gates", () => {
    expect(SCRIPT_SOURCE).not.toMatch(/STRIPE|paymentIntents|charges\.|refunds\.|checkout\.sessions|LIVE_MODE/i);
  });
});

describe("HON-93: the shared notification number's allowlist must be set and well-formed in production", () => {
  it("FAILS a production build when HONE_SMS_STUDIO_ALLOWLIST is unset or empty", () => {
    for (const value of [undefined, "", "  "]) {
      const env: Record<string, string> = { ...PRODUCTION_BASELINE };
      if (value === undefined) delete env.HONE_SMS_STUDIO_ALLOWLIST;
      else env.HONE_SMS_STUDIO_ALLOWLIST = value;
      const r = run(env);
      expect(r.status, String(value)).toBe(1);
      expect(r.stderr).toMatch(/^FAIL shared-sms-number-env: HONE_SMS_STUDIO_ALLOWLIST \(unset or empty/m);
    }
  });
  it("FAILS a production build when the allowlist or the country list is malformed", () => {
    expect(run({ ...PRODUCTION_BASELINE, HONE_SMS_STUDIO_ALLOWLIST: `${SMS_STUDIO_SENTINEL},` }).status).toBe(1);
    expect(run({ ...PRODUCTION_BASELINE, HONE_SMS_STUDIO_ALLOWLIST: "*" }).status).toBe(1);
    const r = run({ ...PRODUCTION_BASELINE, HONE_SMS_SHARED_SENDER_COUNTRIES: "CA,MX" });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/HONE_SMS_SHARED_SENDER_COUNTRIES \(malformed/);
  });
  it.each(["US", " us ", "US,US"])("FAILS a production build when the country list is %j, which would silence the shared number", (countries) => {
    const r = run({ ...PRODUCTION_BASELINE, HONE_SMS_SHARED_SENDER_COUNTRIES: countries });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/HONE_SMS_SHARED_SENDER_COUNTRIES \(without CA/);
  });
  it("PASSES with the two Canadian studios listed, the country list default or CA,US, and never prints an id", () => {
    const two = `${SMS_STUDIO_SENTINEL},6e6e6e6e-0000-4000-8000-00000000c0de`;
    for (const countries of [undefined, "CA", "CA,US"]) {
      const env: Record<string, string> = { ...PRODUCTION_BASELINE, HONE_SMS_STUDIO_ALLOWLIST: two };
      if (countries !== undefined) env.HONE_SMS_SHARED_SENDER_COUNTRIES = countries;
      const r = run(env);
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect(r.stdout).toMatch(/^PASS shared-sms-number-env: HONE_SMS_STUDIO_ALLOWLIST names 2 studios/m);
      expect(r.stdout + r.stderr).not.toContain("c0de");
    }
  });
  it("PASSES with the runbook's well-formed \"no studio\" value, the supported way to stop every shared-number text", () => {
    const r = run({ ...PRODUCTION_BASELINE, HONE_SMS_STUDIO_ALLOWLIST: "00000000-0000-0000-0000-000000000000" });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(readFileSync("docs/runbooks/sms-account-suspension.md", "utf8")).toContain("`00000000-0000-0000-0000-000000000000`");
    expect(readFileSync("docs/runbooks/sms-account-suspension.md", "utf8")).not.toMatch(/set `HONE_SMS_STUDIO_ALLOWLIST` to empty/);
  });
  it("is not checked off production", () => {
    expect(run({ VERCEL_ENV: "preview" }).status).toBe(0);
  });
  it("FAILS a production build when TWILIO_FROM_NUMBER is set but not a literal +1 E.164 number, and never prints it", () => {
    for (const value of ["604-555-0177", "16045550177", "+1 604 555 0177", " +16045550177", "+16045550177 ", "+447700900177", "+1604555017"]) {
      const r = run({ ...PRODUCTION_BASELINE, TWILIO_FROM_NUMBER: value });
      expect(r.status, JSON.stringify(value)).toBe(1);
      expect(r.stderr).toMatch(/^FAIL shared-sms-number-env: TWILIO_FROM_NUMBER \(not a literal \+1 E\.164 number/m);
      expect(r.stdout + r.stderr, JSON.stringify(value)).not.toMatch(/0177/);
    }
  });
  it("FAILS a production build when TWILIO_FROM_NUMBER is unset, since every number would count as the shared one", () => {
    const { TWILIO_FROM_NUMBER: _unset, ...env } = PRODUCTION_BASELINE;
    const r = run(env);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/^FAIL shared-sms-number-env: TWILIO_FROM_NUMBER \(unset/m);
  });
  it("PASSES with a literal +1 E.164 TWILIO_FROM_NUMBER, and never prints it", () => {
    const r = run(PRODUCTION_BASELINE);
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout + r.stderr).not.toMatch(/0177/);
  });
});

describe("the day the shared number's older rules end", () => {
  const withDay = (day?: string) => run({ ...PRODUCTION_BASELINE, ...(day === undefined ? {} : { HONE_SMS_SHARED_NUMBER_HOLD_UNTIL: day }) });
  const FIRST = existingAccountsDay(PRIVACY_PUBLISHED_ON);
  const DAY_BEFORE = FIRST && new Date(Date.parse(FIRST) - 86_400_000).toISOString().slice(0, 10);
  const LATER = "2048-02-29";
  it.each([undefined, "", ...(FIRST ? [FIRST, LATER] : [])])("PASSES with %s", (day) => {
    const r = withDay(day);
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toMatch(day ? /^PASS shared-sms-number-hold-env: .* is a usable day/m : /^PASS shared-sms-number-hold-env: .* is unset, so today's rules .* stay on/m);
  });
  // While the SMS Terms are a draft there is no first day, so every set day is refused.
  it.each([...(DAY_BEFORE ? [DAY_BEFORE] : [LATER]), PRIVACY_PUBLISHED_ON, "24/01/2027", "2027-02-30", "2027-1-24", "soon"])("FAILS with %s", (day) => {
    const r = withDay(day);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/^FAIL shared-sms-number-hold-env: HONE_SMS_SHARED_NUMBER_HOLD_UNTIL is /m);
  });
});

describe("the phone-hash keys must be set and usable by the runtime, except on the test site", () => {
  const KEY = Buffer.alloc(32, 0x5a).toString("base64");
  const SHORT = Buffer.alloc(16, 0x5a).toString("base64");
  const keyed = (keys: string | undefined, active: string | undefined, project?: string) => {
    const env: Record<string, string> = { ...PRODUCTION_BASELINE, ...(project === undefined ? {} : { VERCEL_PROJECT_ID: project }) };
    for (const [name, value] of [["SMS_PHONE_HASH_KEYS", keys], ["SMS_PHONE_HASH_ACTIVE_KEY", active]] as const) {
      if (value === undefined) delete env[name];
      else env[name] = value;
    }
    return run(env);
  };
  const UNSET = [["unset", undefined], ["empty, which the runtime reads as unset", ""]] as const;
  const LIVE = [["the live project", LIVE_PROJECT], ["an unknown project", "prj_other"], ["no project id", undefined]] as const;
  it.each(LIVE.flatMap(([site, project]) => UNSET.map(([how, value]) => [site, how, project, value] as const)))(
    "FAILS for %s with both %s",
    (_site, _how, project, value) => {
      const r = keyed(value, value, project);
      expect(r.status, r.stdout + r.stderr).toBe(1);
      expect(r.stderr).toMatch(/^FAIL sms-phone-hash-env: SMS_PHONE_HASH_KEYS and SMS_PHONE_HASH_ACTIVE_KEY are both unset\./m);
      expect(r.stderr.match(/^FAIL /gm)).toHaveLength(1);
    },
  );
  it.each(UNSET)("PASSES on Kappa, the test site, with both %s", (_how, value) => {
    const r = keyed(value, value, KAPPA_PROJECT);
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toMatch(/^PASS sms-phone-hash-env: .*both unset, which only the test site may do/m);
  });
  it("still FAILS on Kappa when only one of the two is set", () => {
    expect(keyed(undefined, "idsentinel", KAPPA_PROJECT).status).toBe(1);
  });
  it.each([["a preview", { VERCEL_ENV: "preview" }], ["a local build", {}]])("does not check %s of the live project", (_name, env) => {
    expect(run({ ...env, VERCEL_PROJECT_ID: LIVE_PROJECT } as Record<string, string>).status).toBe(0);
  });
  it.each<[string, string | undefined, string | undefined, string]>([
    ["one key", JSON.stringify({ idsentinel: KEY }), "idsentinel", "set and usable"],
    ["a second key kept beside the active one", JSON.stringify({ old: Buffer.alloc(32, 0x5b).toString("base64"), idsentinel: KEY }), "idsentinel", "set and usable"],
  ])("PASSES with %s", (_name, keys, active, said) => {
    const r = keyed(keys, active);
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toMatch(new RegExp(`^PASS sms-phone-hash-env: .*${said}`, "m"));
    for (const secret of [KEY, "idsentinel"]) expect(r.stdout + r.stderr).not.toContain(secret);
  });
  it.each<[string, string | undefined, string | undefined, string]>([
    ["only the keys", JSON.stringify({ idsentinel: KEY }), undefined, "SMS_PHONE_HASH_ACTIVE_KEY is unset while the other is set"],
    ["only the active key", undefined, "idsentinel", "SMS_PHONE_HASH_KEYS is unset while the other is set"],
    ["a blank active key", JSON.stringify({ idsentinel: KEY }), "  ", "one of the two holds only spaces"],
    ["an active key that is not in the list", JSON.stringify({ idsentinel: KEY }), "othersentinel", "SMS_PHONE_HASH_ACTIVE_KEY is not a key id"],
    ["a short key", JSON.stringify({ idsentinel: SHORT }), "idsentinel", "32 random bytes in base64"],
    ["a short key beside a good active one", JSON.stringify({ idsentinel: KEY, old: SHORT }), "idsentinel", "32 random bytes in base64"],
    ["a list that is not JSON", `idsentinel=${KEY}`, "idsentinel", "32 random bytes in base64"],
    ["an empty list", "{}", "idsentinel", "32 random bytes in base64"],
    ["a published test key", JSON.stringify({ idsentinel: Buffer.alloc(32, 0x11).toString("base64") }), "idsentinel", "published test key"],
  ])("FAILS with %s, and prints no value", (_name, keys, active, problem) => {
    const r = keyed(keys, active);
    expect(r.status, r.stdout + r.stderr).toBe(1);
    expect(r.stderr).toMatch(/^FAIL sms-phone-hash-env: /m);
    expect(r.stderr).toContain(problem);
    for (const secret of [KEY, SHORT, "idsentinel", "othersentinel"]) expect(r.stdout + r.stderr).not.toContain(secret);
  });
  it("is not checked off production", () => {
    expect(run({ VERCEL_ENV: "preview", SMS_PHONE_HASH_ACTIVE_KEY: "idsentinel" }).status).toBe(0);
  });
});
