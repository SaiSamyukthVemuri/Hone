#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import path from "node:path";
import { getMigrationState } from "./migration-state.mjs";

const HEARTBEAT_KEY = "reminder_cron:last_success";
const REMINDER_STALE_AFTER_MINUTES = 45;

function deriveExpectedMigrationMax() {
  return getMigrationState().repo_migration_max;
}
const EXPECTED_MIGRATION_MAX = deriveExpectedMigrationMax();

const CRITICAL_RLS_TABLES = [
  "clients",
  "appointments",
  "client_intake_forms",
  "sessions",
  "session_blocks",
  "treatment_images",
  "payment_charge_attempts",
  "ops_alerts",
  "record_keeping_audit_events",
  "record_keeping_disinfectants",
  "record_keeping_exposure_incidents",
  "record_keeping_sterile_items",
];

const results = [];
function record(status, name, detail) {
  results.push({ status, name });
  const tag =
    status === "PASS" ? "PASS " : status === "FAIL" ? "FAIL " : "INCOMPLETE";
  console.log(`  ${tag}  ${name}${detail ? `: ${detail}` : ""}`);
}
const pass = (n, d) => record("PASS", n, d);
const fail = (n, d) => record("FAIL", n, d);
const incomplete = (n, d) => record("INCOMPLETE", n, d);
function report(name, detail) {
  console.log(`  INFO   ${name}${detail ? `: ${detail}` : ""}`);
}

function dbRows(sql) {
  const out = spawnSync(
    "supabase",
    ["db", "query", "--linked", sql],
    { encoding: "utf8", timeout: 60_000 },
  );
  if (out.error) {
    throw new Error(
      `supabase CLI not available (${out.error.code || out.error.message}). ` +
        `Run from the production-linked environment.`,
    );
  }
  if (out.status !== 0) {
    throw new Error(
      `supabase db query failed (exit ${out.status}). Is the CLI linked?`,
    );
  }
  const text = out.stdout || "";
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end === -1 || end < start) {
    throw new Error("Could not parse supabase db query output.");
  }
  let parsed;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    throw new Error("Could not parse supabase db query JSON.");
  }
  if (!parsed || !Array.isArray(parsed.rows)) {
    throw new Error("Unexpected supabase db query shape.");
  }
  return parsed.rows;
}
function scalar(sql) {
  const rows = dbRows(sql);
  const row = rows[0] ?? {};
  const keys = Object.keys(row);
  return keys.length ? row[keys[0]] : undefined;
}

function checkMigrationMax() {
  try {
    const v = scalar(
      "select max(version) as v from supabase_migrations.schema_migrations;",
    );
    if (String(v) === EXPECTED_MIGRATION_MAX) {
      pass("Remote migration max", `= ${EXPECTED_MIGRATION_MAX}`);
    } else {
      fail(
        "Remote migration max",
        `expected ${EXPECTED_MIGRATION_MAX}, remote = ${String(v)}`,
      );
    }
  } catch (e) {
    fail("Remote migration max", e.message);
  }
}

function checkMigrationEffects() {
  try {
    const bucket = dbRows(
      "select count(*) as n, coalesce(bool_and(public = false), false) as private " +
        "from storage.buckets where id = 'treatment-images';",
    )[0];
    if (Number(bucket.n) >= 1 && bucket.private === true) {
      pass("0093 bucket", "treatment-images exists + private");
    } else {
      fail(
        "0093 bucket",
        `exists=${Number(bucket.n) >= 1} private=${bucket.private === true}`,
      );
    }
  } catch (e) {
    fail("0093 bucket", e.message);
  }
  try {
    const policies = Number(
      scalar(
        "select count(*) as n from pg_policies " +
          "where schemaname = 'public' and tablename = 'treatment_images';",
      ),
    );
    const trigger = Number(
      scalar(
        "select count(*) as n from pg_trigger " +
          "where tgname = 'treatment_images_enforce_integrity';",
      ),
    );
    if (policies >= 3 && trigger >= 1) {
      pass(
        "0093 policies/trigger",
        `${policies} treatment_images RLS policies, integrity trigger present`,
      );
    } else {
      fail("0093 policies/trigger", `policies=${policies} trigger=${trigger}`);
    }
  } catch (e) {
    fail("0093 policies/trigger", e.message);
  }

  columnCountCheck(
    "0097 intake link columns",
    "client_intake_forms",
    ["intake_link_last_sent_at", "intake_link_expires_at", "intake_link_send_count"],
    3,
  );

  columnCountCheck(
    "0098 intake reminder columns",
    "appointments",
    [
      "intake_reminder_7d_sent_at",
      "intake_reminder_7d_send_attempts",
      "intake_reminder_7d_claimed_at",
      "intake_reminder_3d_sent_at",
      "intake_reminder_3d_send_attempts",
      "intake_reminder_3d_claimed_at",
    ],
    6,
  );
  try {
    const idx = Number(
      scalar(
        "select count(*) as n from pg_indexes where tablename = 'appointments' " +
          "and indexname in ('appointments_intake_reminder_7d_window_idx', " +
          "'appointments_intake_reminder_3d_window_idx');",
      ),
    );
    idx === 2
      ? pass("0098 reminder indexes", "2/2 window indexes")
      : fail("0098 reminder indexes", `${idx}/2`);
  } catch (e) {
    fail("0098 reminder indexes", e.message);
  }
  try {
    const ok = scalar(
      "select (" +
        "position('intake_reminder_7d' in pg_get_functiondef('public.claim_email_send(uuid,text)'::regprocedure)) > 0 and " +
        "position('intake_reminder_3d' in pg_get_functiondef('public.claim_email_send(uuid,text)'::regprocedure)) > 0 and " +
        "position('intake_reminder_7d' in pg_get_functiondef('public.record_email_result(uuid,text,boolean)'::regprocedure)) > 0 and " +
        "position('intake_reminder_3d' in pg_get_functiondef('public.record_email_result(uuid,text,boolean)'::regprocedure)) > 0" +
        ") as ok;",
    );
    ok === true
      ? pass("0098 RPC branches", "claim_email_send + record_email_result have intake_reminder_7d/3d")
      : fail("0098 RPC branches", "intake_reminder branches missing");
  } catch (e) {
    fail("0098 RPC branches", e.message);
  }

  columnCountCheck(
    "0099 practitioner_note column",
    "treatment_images",
    ["practitioner_note"],
    1,
  );
}

function columnCountCheck(name, table, columns, expected) {
  try {
    const list = columns.map((c) => `'${c}'`).join(", ");
    const n = Number(
      scalar(
        "select count(*) as n from information_schema.columns " +
          `where table_schema = 'public' and table_name = '${table}' ` +
          `and column_name in (${list});`,
      ),
    );
    n === expected
      ? pass(name, `${n}/${expected} columns`)
      : fail(name, `${n}/${expected} columns present`);
  } catch (e) {
    fail(name, e.message);
  }
}

function checkRls() {
  try {
    const list = CRITICAL_RLS_TABLES.map((t) => `'${t}'`).join(", ");
    const row = dbRows(
      "select count(*) as found, " +
        "count(*) filter (where not c.relrowsecurity) as rls_off " +
        "from pg_class c join pg_namespace n on n.oid = c.relnamespace " +
        `where n.nspname = 'public' and c.relkind = 'r' and c.relname in (${list});`,
    )[0];
    const found = Number(row.found);
    const rlsOff = Number(row.rls_off);
    if (found === CRITICAL_RLS_TABLES.length && rlsOff === 0) {
      pass("RLS on critical tables", `${found}/${CRITICAL_RLS_TABLES.length}, all enabled`);
    } else {
      fail(
        "RLS on critical tables",
        `found ${found}/${CRITICAL_RLS_TABLES.length}, ${rlsOff} without RLS`,
      );
    }
  } catch (e) {
    fail("RLS on critical tables", e.message);
  }
}

function checkOpsAlerts() {
  try {
    const n = Number(
      scalar(
        "select count(*) as n from ops_alerts " +
          "where severity = 'critical' and resolved_at is null and (" +
          "event ilike '%payment%' or event ilike '%refund%' or " +
          "event ilike '%stripe%' or event ilike '%charge%');",
      ),
    );
    n === 0
      ? pass("Critical payment ops alerts", "0 unresolved")
      : fail("Critical payment ops alerts", `${n} unresolved (see /admin, not this script)`);
  } catch (e) {
    fail("Critical payment ops alerts", e.message);
  }
}

function checkStripeGates() {
  const out = spawnSync("node", ["scripts/check-stripe-gates.mjs"], {
    encoding: "utf8",
    timeout: 60_000,
  });
  if (out.error) {
    fail("Stripe gates (1/1/0/0)", "could not run check-stripe-gates.mjs");
    return;
  }
  out.status === 0
    ? pass("Stripe gates (1/1/0/0)", "check-stripe-gates.mjs passed")
    : fail("Stripe gates (1/1/0/0)", `check-stripe-gates.mjs exit ${out.status}`);
}

function reportRuntimeMode() {
  const key = process.env.STRIPE_SECRET_KEY || "";
  const shape = key.startsWith("sk_live_")
    ? "sk_live_"
    : key.startsWith("sk_test_")
      ? "sk_test_"
      : key.startsWith("rk_live_")
        ? "rk_live_"
        : key.startsWith("rk_test_")
          ? "rk_test_"
          : key
            ? "unknown-prefix"
            : "absent";
  const allow = process.env.STRIPE_ALLOW_LIVE_MODE === "true";
  report(
    "Runtime Stripe mode (this env-file)",
    `secret-key shape=${shape}, STRIPE_ALLOW_LIVE_MODE=${allow}, reflects the env loaded for this run; confirm the deployment runtime via the Dashboard "Live payments" stat`,
  );
}

function reportPaymentsPosture() {
  try {
    const r = dbRows(
      "select " +
        "count(*) filter (where stripe_livemode = true) as live, " +
        "count(*) filter (where stripe_livemode = false) as test, " +
        "count(*) filter (where stripe_livemode is null) as placeholder " +
        "from studio_payment_settings;",
    )[0];
    report(
      "studio_payment_settings rows",
      `live=${Number(r.live)}, test=${Number(r.test)}, null-mode placeholder=${Number(r.placeholder)}`,
    );
  } catch (e) {
    report("studio_payment_settings rows", `unavailable: ${e.message}`);
  }
  try {
    const r = dbRows(
      "select " +
        "count(*) as live_connected, " +
        "count(*) filter (where stripe_charges_enabled = true) as charges, " +
        "count(*) filter (where stripe_payouts_enabled = true) as payouts, " +
        "count(*) filter (where stripe_account_status = 'enabled') as enabled " +
        "from studio_payment_settings where stripe_livemode = true and stripe_account_id is not null;",
    )[0];
    report(
      "Live connected accounts (redacted, counts only)",
      `count=${Number(r.live_connected)}, charges_enabled=${Number(r.charges)}, payouts_enabled=${Number(r.payouts)}, account_status=enabled=${Number(r.enabled)}`,
    );
  } catch (e) {
    report("Live connected accounts (redacted, counts only)", `unavailable: ${e.message}`);
  }
  try {
    const r = dbRows(
      "select " +
        "count(*) filter (where stripe_livemode = true) as live, " +
        "count(*) filter (where stripe_livemode = false) as test " +
        "from client_payment_methods where status = 'active';",
    )[0];
    report("Active cards on file", `live=${Number(r.live)}, test=${Number(r.test)}`);
  } catch (e) {
    report("Active cards on file", `unavailable: ${e.message}`);
  }
  try {
    const rows = dbRows(
      "select stripe_livemode, status, count(*) as n from payment_charge_attempts " +
        "group by 1, 2 order by 1, 2;",
    );
    const fmt = (mode) =>
      rows
        .filter((x) => x.stripe_livemode === mode)
        .map((x) => `${x.status}=${Number(x.n)}`)
        .join(", ") || "none";
    report("Charge attempts (live)", fmt(true));
    report("Charge attempts (test)", fmt(false));
  } catch (e) {
    report("Charge attempts by mode/status", `unavailable: ${e.message}`);
  }
  try {
    const r = dbRows(
      "select " +
        "count(*) filter (where stripe_livemode = true) as live_total, " +
        "count(*) filter (where stripe_livemode = true and error is not null) as live_errored, " +
        "count(*) filter (where stripe_livemode = true and processed_at is null) as live_unprocessed " +
        "from stripe_events;",
    )[0];
    report(
      "Live webhook events",
      `total=${Number(r.live_total)}, errored=${Number(r.live_errored)}, unprocessed=${Number(r.live_unprocessed)}`,
    );
  } catch (e) {
    report("Live webhook events", `unavailable: ${e.message}`);
  }
  try {
    const n = Number(
      scalar(
        "select count(*) as n from ops_alerts " +
          "where severity = 'warning' and resolved_at is null and (" +
          "event ilike '%payment%' or event ilike '%refund%' or " +
          "event ilike '%stripe%' or event ilike '%charge%');",
      ),
    );
    report("Warning payment ops alerts", `${n} unresolved (critical is a gate above)`);
  } catch (e) {
    report("Warning payment ops alerts", `unavailable: ${e.message}`);
  }
}

async function checkHeartbeat() {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) {
    incomplete(
      "Reminder scheduler heartbeat",
      "UPSTASH_REDIS_REST_URL/TOKEN not set: verify the Reminder scheduler card in /admin (see runbook)",
    );
    return;
  }
  try {
    const res = await fetch(`${url}/get/${HEARTBEAT_KEY}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      incomplete("Reminder scheduler heartbeat", `Upstash GET failed (status ${res.status})`);
      return;
    }
    const body = await res.json();
    const raw = body?.result;
    if (!raw) {
      fail("Reminder scheduler heartbeat", "no heartbeat recorded (scheduler may be down)");
      return;
    }
    const hb = typeof raw === "string" ? JSON.parse(raw) : raw;
    const at = hb?.at;
    const parsed = at ? Date.parse(at) : NaN;
    if (Number.isNaN(parsed)) {
      fail("Reminder scheduler heartbeat", "heartbeat has no valid timestamp");
      return;
    }
    const ageMinutes = Math.max(0, Math.round((Date.now() - parsed) / 60000));
    ageMinutes <= REMINDER_STALE_AFTER_MINUTES
      ? pass("Reminder scheduler heartbeat", `fresh (${ageMinutes} min ≤ ${REMINDER_STALE_AFTER_MINUTES})`)
      : fail("Reminder scheduler heartbeat", `stale (${ageMinutes} min > ${REMINDER_STALE_AFTER_MINUTES})`);
  } catch {
    incomplete("Reminder scheduler heartbeat", "Upstash read errored");
  }
}

async function main() {
  console.log("Read-only production verification (PR #308)");
  console.log("Automated remote checks, no writes, no secrets, no PII.\n");

  console.log("Migration state:");
  checkMigrationMax();
  checkMigrationEffects();

  console.log("\nAccess control:");
  checkRls();

  console.log("\nPayments posture (gates):");
  checkOpsAlerts();
  checkStripeGates();

  console.log("\nPayments posture (report, not gates, counts only):");
  reportRuntimeMode();
  reportPaymentsPosture();

  console.log("\nScheduler:");
  await checkHeartbeat();

  const failed = results.filter((r) => r.status === "FAIL");
  const incompletes = results.filter((r) => r.status === "INCOMPLETE");
  const passed = results.filter((r) => r.status === "PASS");

  console.log(
    `\nSummary: ${passed.length} PASS, ${failed.length} FAIL, ${incompletes.length} INCOMPLETE`,
  );
  console.log(
    "\nMANUAL checks still required (NOT covered here. See docs/16 §17.13):\n" +
      "  - Vercel PRODUCTION env: OPS_ALERT_EMAILS set, Upstash set, " +
      "STRIPE_ALLOW_LIVE_MODE and the Stripe key mode match the intended " +
      "deployment posture (production is live-capable).\n" +
      "  - Stripe dashboard: mode / keys / connected-account state.\n" +
      "  - Supabase dashboard → Storage → policies: confirm storage.objects has " +
      "no authenticated/anon policy granting access to treatment-images; 0093 " +
      "dropped those policies, so objects must be service-role-only; confirm no " +
      "foreign-bucket policy OR-combines onto storage.objects. (storage.objects " +
      "policies are not introspectable from the linked query role, so this stays " +
      "manual.)\n" +
      "  - Optional: read-only Vercel production log sample for 5xx/errors.\n" +
      "  - Reminder scheduler external dashboard if the heartbeat was INCOMPLETE.",
  );

  if (failed.length > 0 || incompletes.length > 0) {
    console.log(
      "\nNOT VERIFIED ✗, automated checks did not fully pass (or could not be " +
        "verified). Do NOT treat production as ready. Resolve every FAIL/INCOMPLETE.",
    );
    process.exit(1);
  }
  console.log(
    "\nPRODUCTION VERIFIED ✓ (automated checks). Complete the MANUAL checks " +
      "above before Willow's live onboarding or broadening sensitive-data use. " +
      "The 'report' lines above are observations, not gates.",
  );
  process.exit(0);
}

main().catch((e) => {
  console.log(`  FAIL   verify-production crashed, ${e?.message ?? "unknown error"}`);
  console.log("\nNOT VERIFIED ✗");
  process.exit(1);
});
