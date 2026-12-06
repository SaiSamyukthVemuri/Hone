import { execFileSync } from "node:child_process";
import { basename } from "node:path";
import type { FullConfig } from "@playwright/test";
import { E2E_DB_URL } from "./helpers/local-env";
import {
  fingerprintDatabaseState,
  runSchemaPreflight,
  SCHEMA_FINGERPRINT_ENV,
} from "./helpers/schema-preflight";
import {
  assertSentryEgressGuardWired,
  markSentryEgress,
  SENTRY_EGRESS_MARK_ENV,
} from "./helpers/sentry-egress";
import { assertTwilioEgressFakeWired } from "./helpers/twilio-egress";

function laneFor(configFile: string | undefined): string {
  const f = configFile ? basename(configFile) : "";
  if (f.includes("payment")) return "browser e2e (payment / fake-stripe)";
  if (f.includes("mobile")) return "browser e2e (mobile completion)";
  if (f.includes("google")) return "browser e2e (fake-google calendar)";
  if (f.includes("playwright.config")) return "browser e2e (local stack)";
  return `browser e2e (${f || "unknown config"})`;
}

function checkoutIdentity(): { branch: string; sha: string } {
  const git = (args: string[]) => {
    try {
      return execFileSync("git", args, { encoding: "utf8", timeout: 10_000 }).trim();
    } catch {
      return "(unavailable)";
    }
  };
  return {
    branch: git(["rev-parse", "--abbrev-ref", "HEAD"]),
    sha: git(["rev-parse", "HEAD"]),
  };
}

export default async function globalSetup(config: FullConfig): Promise<void> {
  assertSentryEgressGuardWired(config.webServer?.env);
  process.env[SENTRY_EGRESS_MARK_ENV] = String(markSentryEgress().offset);
  assertTwilioEgressFakeWired(config.webServer?.env);

  const lane = laneFor(config.configFile);
  const context = checkoutIdentity();

  const verdict = await runSchemaPreflight(
    {
      lane,
      databaseUrl: E2E_DB_URL,
    },
    context,
  );

  if (verdict.ok) {
    const fingerprint = fingerprintDatabaseState(verdict.state);
    process.env[SCHEMA_FINGERPRINT_ENV] = fingerprint;

    console.log(
      `[e2e schema preflight] OK — ${lane}: ${verdict.matched} migration(s) match between ` +
        `${context.branch}@${context.sha.slice(0, 8)} and the local Supabase stack ` +
        `(fingerprint ${fingerprint}, incarnation included; re-checked at end of run).`,
    );
  }
}
