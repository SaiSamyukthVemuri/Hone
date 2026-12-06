import { E2E_DB_URL } from "./helpers/local-env";
import {
  fingerprintDatabaseState,
  readLocalDatabaseState,
  SCHEMA_FINGERPRINT_ENV,
} from "./helpers/schema-preflight";
import { SENTRY_EGRESS_MARK_ENV, sentryEgressReport } from "./helpers/sentry-egress";

function reportSentryEgress(): void {
  const mark = process.env[SENTRY_EGRESS_MARK_ENV];
  if (mark === undefined) return;
  try {
    for (const line of sentryEgressReport({ offset: Number(mark) })) console.log(line);
  } catch (err) {
    console.log(
      `[sentry egress guard] report unavailable: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

export default async function globalTeardown(): Promise<void> {
  reportSentryEgress();

  const expected = process.env[SCHEMA_FINGERPRINT_ENV];
  if (!expected) {
    return;
  }

  let actual: string;
  try {
    actual = fingerprintDatabaseState(await readLocalDatabaseState(E2E_DB_URL, "teardown"));
  } catch (err) {
    throw new Error(
      [
        "",
        "=".repeat(72),
        "E2E SCHEMA POSTFLIGHT FAILED — database unreadable at end of run",
        "=".repeat(72),
        "",
        `  ${err instanceof Error ? err.message : String(err)}`,
        "",
        "  The suite ran, but the database it ran against cannot be re-verified,",
        "  so this run's results are not evidence. Re-run against a stack that",
        "  stays available for the whole run.",
        "=".repeat(72),
        "",
      ].join("\n"),
    );
  }

  if (actual === expected) return;

  throw new Error(
    [
      "",
      "=".repeat(72),
      "E2E SCHEMA POSTFLIGHT FAILED — the database changed DURING this run",
      "=".repeat(72),
      "",
      "The preflight verified this database against the checkout before the",
      "suite started. It is not the same database now.",
      "",
      `  database fingerprint at start: ${expected}`,
      `  database fingerprint at end:   ${actual}`,
      "",
      "  The fingerprint covers the applied migration set AND a database",
      "  incarnation, so this also fires when a reset restored the SAME",
      "  migrations — `A -> reset -> A` is still a different database, and a",
      "  run that spanned the replacement is still not evidence.",
      "",
      "Almost certainly another worktree ran `supabase db reset --local` while",
      "this suite was running. The stack is shared — see",
      "scripts/worktree-resources.mjs, SHARED_RESOURCES.",
      "",
      "THIS RUN'S RESULTS ARE NOT EVIDENCE, whether the specs passed or failed.",
      "Part of the suite ran against one schema and part against another, and a",
      "replacement schema is often similar enough that the specs still pass.",
      "",
      "What to do:",
      "  * re-run on a stack no other lane will reset mid-run; or",
      "  * coordinate so no reset lands inside another lane's run.",
      "",
      "  This guard detects the change; it cannot prevent it. Preventing it needs",
      "  per-worktree database isolation, which is a separate change.",
      "=".repeat(72),
      "",
    ].join("\n"),
  );
}
