#!/usr/bin/env node

const REQUIRED_PUBLIC_RATELIMIT_ENV = [
  "UPSTASH_REDIS_REST_URL",
  "UPSTASH_REDIS_REST_TOKEN",
];

const OPS_ALERT_DELIVERY_ENV_VAR = "OPS_ALERT_EMAILS";

function isProductionDeploy() {
  return process.env.VERCEL_ENV === "production";
}

function isMissing(name) {
  const value = process.env[name];
  return value === undefined || value === null || value.length === 0;
}

function opsAlertRecipientCount() {
  const raw = process.env[OPS_ALERT_DELIVERY_ENV_VAR];
  if (!raw) return 0;
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0).length;
}

const DURABLE_WAITLIST_ENV_VAR = "NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS";

const WAITLIST_GATE_ENV_VAR = "NEW_CLIENT_WAITLIST_STUDIO_SLUGS";

const MODERN_WRITER_SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

function durableWaitlistActivation() {
  const raw = process.env[DURABLE_WAITLIST_ENV_VAR];
  const supplied = !raw
    ? []
    : raw
        .split(",")
        .map((entry) => entry.trim().toLowerCase())
        .filter((entry) => entry.length > 0);

  const configured = new Set();
  let unconventional = 0;
  for (const entry of supplied) {
    configured.add(entry);
    if (!MODERN_WRITER_SLUG_RE.test(entry)) unconventional += 1;
  }

  return {
    supplied: supplied.length,
    configured: configured.size,
    unconventional,
  };
}

const GOOGLE_CALENDAR_ENV = {
  key: "GOOGLE_TOKEN_ENCRYPTION_KEY",
  keyVersion: "GOOGLE_TOKEN_ENCRYPTION_KEY_VERSION",
  clientId: "GOOGLE_OAUTH_CLIENT_ID",
  clientSecret: "GOOGLE_OAUTH_CLIENT_SECRET",
};

function decodedKeyLength(raw) {
  try {
    const t = String(raw).trim();
    const buf = /^[0-9a-fA-F]{64}$/.test(t)
      ? Buffer.from(t, "hex")
      : Buffer.from(t, "base64");
    return buf.length;
  } catch {
    return -1;
  }
}

function googleCalendarConfigGate() {
  const names = Object.values(GOOGLE_CALENDAR_ENV);
  const anySet = names.some((n) => !isMissing(n));
  if (!anySet) return { pass: true, dormant: true, problems: [] };

  const problems = [];
  for (const n of names) {
    if (isMissing(n)) problems.push(`${n} (missing while other Google vars are set)`);
  }
  if (!isMissing(GOOGLE_CALENDAR_ENV.key)) {
    const len = decodedKeyLength(process.env[GOOGLE_CALENDAR_ENV.key]);
    if (len !== 32) {
      problems.push(
        `${GOOGLE_CALENDAR_ENV.key} (must decode to exactly 32 bytes; got ${len < 0 ? "unparseable" : len})`,
      );
    }
  }
  if (!isMissing(GOOGLE_CALENDAR_ENV.keyVersion)) {
    const v = Number(String(process.env[GOOGLE_CALENDAR_ENV.keyVersion]).trim());
    if (!Number.isInteger(v) || v <= 0) {
      problems.push(`${GOOGLE_CALENDAR_ENV.keyVersion} (must be a positive integer)`);
    }
  }
  return { pass: problems.length === 0, dormant: false, problems };
}

// Constraint: an unset shared-number allowlist silences every studio on it, so production must set it.
const SMS_STUDIO_ALLOWLIST_ENV = "HONE_SMS_STUDIO_ALLOWLIST";
const SMS_SHARED_SENDER_COUNTRIES_ENV = "HONE_SMS_SHARED_SENDER_COUNTRIES";
const STUDIO_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// Constraint: literal E.164 +1 NANP, the same rule as SHARED_CA_FROM in lib/sms/studio-sender.ts.
const SHARED_CA_FROM_RE = /^\+1[0-9]{10}$/;

function sharedSmsNumberGate() {
  const problems = [];
  const raw = process.env[SMS_STUDIO_ALLOWLIST_ENV];
  let studios = 0;
  if (raw === undefined || raw.trim() === "") {
    problems.push(`${SMS_STUDIO_ALLOWLIST_ENV} (unset or empty: no studio would text from the shared number)`);
  } else {
    const ids = raw.split(",").map((part) => part.trim().toLowerCase());
    if (ids.some((id) => !STUDIO_UUID_RE.test(id))) problems.push(`${SMS_STUDIO_ALLOWLIST_ENV} (malformed: must be comma-separated studio UUIDs)`);
    else studios = new Set(ids).size;
  }
  const from = process.env.TWILIO_FROM_NUMBER;
  if (from === undefined) {
    problems.push("TWILIO_FROM_NUMBER (unset: Hone could not tell its shared number from a studio's own number)");
  } else if (!SHARED_CA_FROM_RE.test(from)) {
    problems.push("TWILIO_FROM_NUMBER (not a literal +1 E.164 number such as +16045550100: the runtime would refuse every shared-number text)");
  }
  const countries = process.env[SMS_SHARED_SENDER_COUNTRIES_ENV];
  if (countries !== undefined && countries.trim() !== "") {
    const parts = countries.split(",").map((part) => part.trim().toUpperCase());
    if (parts.some((part) => part !== "CA" && part !== "US")) problems.push(`${SMS_SHARED_SENDER_COUNTRIES_ENV} (malformed: only CA and US)`);
    else if (!parts.includes("CA")) problems.push(`${SMS_SHARED_SENDER_COUNTRIES_ENV} (without CA: the shared number would send nothing)`);
  }
  return { pass: problems.length === 0, studios, problems };
}

const SMS_SHARED_NUMBER_HOLD_ENV = "HONE_SMS_SHARED_NUMBER_HOLD_UNTIL";

async function sharedNumberHoldGate() {
  const day = process.env[SMS_SHARED_NUMBER_HOLD_ENV]?.trim() ?? "";
  if (day === "") return { pass: true, unset: true };
  const at = new Date(`${day}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== day) {
    return { pass: false, problem: "not a real day written YYYY-MM-DD" };
  }
  // Constraint: studios were promised notice, so this day follows the publish day of the SMS Terms.
  const { existingAccountsDay, PRIVACY_PUBLISHED_ON } = await import("../lib/legal/policy-dates.ts");
  const earliest = existingAccountsDay(PRIVACY_PUBLISHED_ON);
  if (earliest === null) return { pass: false, problem: "set while the SMS Terms have no publish day" };
  if (day < earliest) return { pass: false, problem: `earlier than ${earliest}, when the new SMS Terms start for existing accounts` };
  return { pass: true, unset: false };
}

const SMS_PHONE_HASH_ENV = ["SMS_PHONE_HASH_KEYS", "SMS_PHONE_HASH_ACTIVE_KEY"];

const SMS_PHONE_HASH_PROBLEM = {
  keyring_missing: "one of the two holds only spaces",
  keyring_malformed: "SMS_PHONE_HASH_KEYS must be a JSON map of key id to 32 random bytes in base64",
  active_key_unknown: "SMS_PHONE_HASH_ACTIVE_KEY is not a key id in SMS_PHONE_HASH_KEYS",
  test_key_refused: "SMS_PHONE_HASH_KEYS holds a published test key",
};

async function smsPhoneHashGate() {
  const unset = SMS_PHONE_HASH_ENV.filter(isMissing);
  if (unset.length === SMS_PHONE_HASH_ENV.length) {
    // Security: only the known test site may build without the keys. An unknown project counts as the live site.
    const { deploySite } = await import("../lib/deploy-site.ts");
    return deploySite() === "kappa" ? { pass: true, dormant: true } : { pass: false, problem: `${SMS_PHONE_HASH_ENV.join(" and ")} are both unset` };
  }
  if (unset.length > 0) return { pass: false, problem: `${unset[0]} is unset while the other is set` };
  // Constraint: the runtime's own parser decides, so this check cannot drift from what a send accepts.
  await import("./register-ts-imports.mjs");
  const { loadPhoneHashKeyring } = await import("../lib/sms/phone-hash-core.ts");
  const loaded = loadPhoneHashKeyring(process.env);
  return loaded.ok ? { pass: true, dormant: false } : { pass: false, problem: SMS_PHONE_HASH_PROBLEM[loaded.reason] };
}

async function main() {
  if (!isProductionDeploy()) {
    process.stdout.write(
      `SKIP public-rate-limit-env: not a production deploy ` +
        `(VERCEL_ENV=${process.env.VERCEL_ENV ?? "unset"}). ` +
        `Required production env vars (Upstash rate-limit + ${OPS_ALERT_DELIVERY_ENV_VAR} ` +
        `critical-alert delivery) are checked only on Vercel production builds.\n` +
        `SKIP stage-b-durable-waitlist-env: the production-only durable-waitlist ` +
        `configuration report does not run for this build. Runtime exact-membership ` +
        `remains the activation control.\n`,
    );
    process.exit(0);
  }

  let failed = false;

  if (process.env.HONE_E2E_SLOT_READ_FAULT !== undefined) {
    process.stdout.write(
      `FAIL e2e-slot-read-fault: HONE_E2E_SLOT_READ_FAULT is set on a Vercel ` +
        `production build. This test-only fault seam must never exist in production.\n`,
    );
    failed = true;
  }

  const gcal = googleCalendarConfigGate();
  if (gcal.pass) {
    process.stdout.write(
      gcal.dormant
        ? `PASS google-calendar-env: Google Calendar is unprovisioned (all vars absent), ` +
            `dormant; the connection flag must stay OFF until GOOGLE_TOKEN_ENCRYPTION_KEY ` +
            `(+ _VERSION), GOOGLE_OAUTH_CLIENT_ID/SECRET are set.\n`
        : `PASS google-calendar-env: Google Calendar OAuth/crypto config present and well-formed.\n`,
    );
  } else {
    failed = true;
    process.stderr.write(
      `FAIL google-calendar-env: Google Calendar config is partially set or malformed in production: ` +
        `${gcal.problems.join("; ")}.\n` +
        `A half-configured or malformed Google integration must not ship: a truncated ` +
        `GOOGLE_TOKEN_ENCRYPTION_KEY fails closed at runtime and a missing key version breaks ` +
        `rotation. Fix: set ALL of ${Object.values(GOOGLE_CALENDAR_ENV).join(", ")} correctly, ` +
        `or unset them all to keep the feature dormant.\n`,
    );
  }

  const sms = sharedSmsNumberGate();
  if (sms.pass) {
    process.stdout.write(
      `PASS shared-sms-number-env: ${SMS_STUDIO_ALLOWLIST_ENV} names ${sms.studios} ` +
        `studio${sms.studios === 1 ? "" : "s"} for the shared notification number` +
        (isMissing(SMS_SHARED_SENDER_COUNTRIES_ENV) ? ` (countries: default CA).\n` : ` (${SMS_SHARED_SENDER_COUNTRIES_ENV} well-formed).\n`),
    );
  } else {
    failed = true;
    process.stderr.write(
      `FAIL shared-sms-number-env: ${sms.problems.join("; ")}.\n` +
        `The shared notification number fails closed (HON-93): without a well-formed allowlist and a literal E.164 From no studio texts from it, ` +
        `which would silence the studios that text from it today. Fix: set ${SMS_STUDIO_ALLOWLIST_ENV} in the Vercel ` +
        `Production environment to the studios approved for the shared number (docs/runbooks/sms-p0-activation.md), and TWILIO_FROM_NUMBER to the ` +
        `shared number written exactly as +1 and ten digits, then redeploy.\n`,
    );
  }

  const hold = await sharedNumberHoldGate();
  if (hold.pass) {
    process.stdout.write(
      `PASS shared-sms-number-hold-env: ${SMS_SHARED_NUMBER_HOLD_ENV} ` +
        (hold.unset ? `is unset, so today's rules for the shared number stay on and the public pages name no day.\n` : `is a usable day.\n`),
    );
  } else {
    failed = true;
    process.stderr.write(
      `FAIL shared-sms-number-hold-env: ${SMS_SHARED_NUMBER_HOLD_ENV} is ${hold.problem}.\n` +
        `Until that day a STOP to Hone's shared number stops texts from every studio, as its studios were told. Fix: set it in the Vercel ` +
        `Production environment to the day in the notice to those studios (docs/runbooks/sms-p0-activation.md), or unset it, then redeploy.\n`,
    );
  }

  const phoneHash = await smsPhoneHashGate();
  if (phoneHash.pass) {
    process.stdout.write(
      phoneHash.dormant
        ? `PASS sms-phone-hash-env: ${SMS_PHONE_HASH_ENV.join(" and ")} are both unset, which only the test site may do.\n`
        : `PASS sms-phone-hash-env: ${SMS_PHONE_HASH_ENV.join(" and ")} are set and usable.\n`,
    );
  } else {
    failed = true;
    process.stderr.write(
      `FAIL sms-phone-hash-env: ${phoneHash.problem}.\n` +
        `Without usable keys no STOP or START is recorded. A STOP is at most held on the client and waitlist rows with that phone, without its message id, ` +
        `and a phone with no such row gets no block at all. Fix: set both ${SMS_PHONE_HASH_ENV.join(" and ")} correctly ` +
        `in the Vercel Production environment (docs/10_DEPLOYMENT_AND_ENV.md), then redeploy.\n`,
    );
  }

  const missing = REQUIRED_PUBLIC_RATELIMIT_ENV.filter(isMissing);
  if (missing.length === 0) {
    process.stdout.write(
      `PASS public-rate-limit-env: all required Upstash vars present in production ` +
        `(${REQUIRED_PUBLIC_RATELIMIT_ENV.join(", ")}).\n`,
    );
  } else {
    failed = true;
    process.stderr.write(
      `FAIL public-rate-limit-env: missing required Upstash env var(s) in production: ` +
        `${missing.join(", ")}.\n` +
        `Public unauthenticated rate limiting (lib/rate-limit/public.ts) FAILS OPEN when these are unset, ` +
        `silently removing abuse protection from public booking / portal-login / token / marketing routes in production.\n` +
        `Fix: set the missing var(s) in the Vercel Production environment, then redeploy.\n` +
        `This gate has no bypass: a missing-config fail-open must not ship to production. ` +
        `A transient Upstash OUTAGE does not trip this gate (the vars stay set) and is handled at runtime by the deliberate, logged fail-open path.\n`,
    );
  }

  if (opsAlertRecipientCount() > 0) {
    process.stdout.write(
      `PASS ops-alert-delivery-env: ${OPS_ALERT_DELIVERY_ENV_VAR} configured in production ` +
        `(>=1 critical-alert recipient).\n`,
    );
  } else {
    failed = true;
    process.stderr.write(
      `FAIL ops-alert-delivery-env: ${OPS_ALERT_DELIVERY_ENV_VAR} is required in production ` +
        `and must list at least one recipient (comma-separated; a whitespace-only or comma-only value counts as none).\n` +
        `Critical ops alerts (payment / storage / cron / webhook failures) email these recipients via ` +
        `lib/ops/alert-email.ts; when unset they exist only as a durable ops_alerts row + the /admin/ops-alerts ` +
        `page, so operators may not see a critical failure in time.\n` +
        `Fix: set ${OPS_ALERT_DELIVERY_ENV_VAR} in the Vercel Production environment, then redeploy.\n`,
    );
  }

  const durable = durableWaitlistActivation();
  if (durable.configured === 0) {
    process.stdout.write(
      `PASS stage-b-durable-waitlist-env: ${DURABLE_WAITLIST_ENV_VAR} names no studio ` +
        `in production; the durable new-client waitlist stays dark and every studio ` +
        `remains on the WAIT-01 commit point.\n`,
    );
  } else {
    const duplicates = durable.supplied - durable.configured;
    process.stdout.write(
      `PASS stage-b-durable-waitlist-env: ${DURABLE_WAITLIST_ENV_VAR} carries ` +
        `${durable.configured} distinct normalised configuration ` +
        `entr${durable.configured === 1 ? "y" : "ies"} in production.` +
        (duplicates > 0
          ? ` (${durable.supplied} entries supplied; ${duplicates} duplicate normalised away, ` +
            `exactly as the runtime does.)`
          : "") +
        ` CONFIG SHAPE ONLY: this build-time check has no database access, so it does not ` +
        `prove any entry identifies a studio, and it does not read ${WAITLIST_GATE_ENV_VAR}, ` +
        `so it cannot tell whether a named studio's new-client intake is waitlisted at all. ` +
        `Treat ${durable.configured} as the MOST studios this value could activate, not as a ` +
        `count of studios activated; verify activation in the product. Every studio not ` +
        `named here stays dark.\n`,
    );
  }

  if (durable.unconventional > 0) {
    process.stdout.write(
      `WARN stage-b-durable-waitlist-env: ${durable.unconventional} of ${durable.supplied} ` +
        `configured entr${durable.supplied === 1 ? "y" : "ies"} ` +
        `${durable.unconventional === 1 ? "falls" : "fall"} outside the slug ` +
        `convention used by current application writers (1-64 characters; lowercase letters, ` +
        `digits and hyphens; no leading or trailing hyphen).\n` +
        `That convention is what today's writers ENFORCE, not what the column PERMITS: ` +
        `studios.slug carries a UNIQUE constraint and no shape or length check, so a legacy, ` +
        `backfilled or directly-created row may sit outside it and still be matched exactly by ` +
        `the runtime. This is NOT evidence either way about whether a studio matches, and it ` +
        `does NOT fail the build.\n` +
        `No value is ever interpreted as a pattern: a wildcard character is compared ` +
        `literally and never expanded, so enabling N studios still means naming N slugs. ` +
        `Verify activation in the product.\n`,
    );
  }

  process.exit(failed ? 1 : 0);
}

await main();
