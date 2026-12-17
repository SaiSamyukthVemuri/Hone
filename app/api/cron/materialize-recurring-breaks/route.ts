import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { isAuthorizedCronRequest } from "@/lib/cron/auth";
import { recordOpsAlert } from "@/lib/ops/alerts";
import { recordReminderSchedulerHealthAlert } from "@/lib/cron/reminder-heartbeat";
import { checkRetentionHealthForCron } from "@/lib/waitlist/retention-run";
import { maxPublicBookingHorizonDays } from "@/lib/booking/horizon";
import { dbErrorCode, thrownErrorClass } from "@/lib/logging/error-class";

const HORIZON_DAYS = maxPublicBookingHorizonDays() + 14;

type RuleRow = {
  id: string;
  studio_id: string;
  studio: { timezone: string | null } | { timezone: string | null }[] | null;
};

type ExtensionDay = { skipped_on: string; outcome: string };

// Constraint: until 0524 is applied extend_recurring_break_rule does not exist; fall back to the strict command.
const MISSING_FUNCTION_CODES = new Set(["PGRST202", "42883"]);

type Failure = {
  rule_id: string;
  studio_id: string;
  error: string;
  code: string | null;
};

function horizonEndInTz(tz: string): string {
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  const [y, m, d] = today.split("-").map(Number);
  const noon = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  noon.setUTCDate(noon.getUTCDate() + HORIZON_DAYS);
  return `${noon.getUTCFullYear()}-${String(noon.getUTCMonth() + 1).padStart(2, "0")}-${String(noon.getUTCDate()).padStart(2, "0")}`;
}

export async function GET(req: Request) {
  if (!isAuthorizedCronRequest(req)) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }

  const startedAt = Date.now();
  try {
    const admin = createAdminClient();
    const { data, error } = await admin
      .from("studio_recurring_break_rules")
      .select("id, studio_id, studio:studios(timezone)")
      .eq("active", true);

    if (error) {
      await recordOpsAlert({
        severity: "critical",
        event: "cron_route_failed",
        message: error.message,
        route: "/api/cron/materialize-recurring-breaks",
        safeDetails: {
          stage: "rule_lookup",
          code: error.code ?? null,
          duration_ms: Date.now() - startedAt,
        },
      });
      return NextResponse.json(
        { ok: false, error: "cron_failed" },
        { status: 500 },
      );
    }

    const rules = (data ?? []) as RuleRow[];
    const failures: Failure[] = [];
    let succeeded = 0;
    let shortened = 0;
    let covered = 0;
    const skipped: { rule_id: string; studio_id: string; date: string; outcome: string }[] = [];

    for (const r of rules) {
      const studio = Array.isArray(r.studio) ? (r.studio[0] ?? null) : r.studio;
      const tz = studio?.timezone ?? "America/Toronto";
      const horizonEnd = horizonEndInTz(tz);
      const args = { p_rule_id: r.id, p_horizon_end: horizonEnd };
      let { data: days, error: rpcErr } = await admin.rpc("extend_recurring_break_rule", args);
      if (rpcErr && MISSING_FUNCTION_CODES.has(rpcErr.code ?? "")) {
        ({ data: days, error: rpcErr } = await admin.rpc("materialize_recurring_break_rule", args));
        days = [];
      }
      if (rpcErr) {
        const event =
          rpcErr.code === "23P01"
            ? "recurring_break_materialization_conflict"
            : "recurring_break_materialization_error";
        console.error(
          JSON.stringify({
            event,
            rule_id: r.id,
            studio_id: r.studio_id,
            code: dbErrorCode(rpcErr),
            timestamp: new Date().toISOString(),
          }),
        );
        failures.push({
          rule_id: r.id,
          studio_id: r.studio_id,
          error: dbErrorCode(rpcErr),
          code: dbErrorCode(rpcErr),
        });
        continue;
      }
      for (const day of (Array.isArray(days) ? days : []) as ExtensionDay[]) {
        if (day.outcome === "shortened") shortened += 1;
        else if (day.outcome === "covered") covered += 1;
        else if (day.outcome === "skipped" || day.outcome === "shortened_shared") {
          skipped.push({ rule_id: r.id, studio_id: r.studio_id, date: day.skipped_on, outcome: day.outcome });
        }
      }
      succeeded += 1;
    }

    if (skipped.length > 0) {
      console.warn(
        JSON.stringify({
          event: "recurring_break_occurrences_skipped",
          skipped_occurrences: skipped.length,
          skipped: skipped.slice(0, 50),
          timestamp: new Date().toISOString(),
        }),
      );
      await recordOpsAlert({
        severity: "warning",
        event: "recurring_break_occurrences_skipped",
        message: `${skipped.length} recurring-break day(s) opened break time around a booking.`,
        route: "/api/cron/materialize-recurring-breaks",
        safeDetails: { skipped_occurrences: skipped.length, skipped: skipped.slice(0, 50) },
      });
    }

    if (failures.length > 0) {
      await recordOpsAlert({
        severity: "warning",
        event: "recurring_break_materialization_failures",
        message: `${failures.length}/${rules.length} recurring-break rules failed materialization.`,
        route: "/api/cron/materialize-recurring-breaks",
        safeDetails: {
          rules_processed: rules.length,
          failures_count: failures.length,
          succeeded,
          failure_codes: failures.map((f) => f.code ?? "unknown").slice(0, 50),
        },
      });
    }

    return NextResponse.json({
      ok: failures.length === 0,
      rules_processed: rules.length,
      succeeded,
      shortened_occurrences: shortened,
      covered_occurrences: covered,
      skipped_occurrences: skipped.length,
      failures,
    });
  } catch (err) {
    await recordOpsAlert({
      severity: "critical",
      event: "cron_route_failed",
      message:
        err instanceof Error ? err.message : String(err ?? "unknown error"),
      route: "/api/cron/materialize-recurring-breaks",
      safeDetails: {
        duration_ms: Date.now() - startedAt,
      },
    });
    return NextResponse.json(
      { ok: false, error: "cron_failed" },
      { status: 500 },
    );
  } finally {
    try {
      await recordReminderSchedulerHealthAlert();
    } catch (healthErr) {
      console.error(
        JSON.stringify({
          event: "reminder_scheduler_health_check_threw",
          route: "/api/cron/materialize-recurring-breaks",
          err_class: thrownErrorClass(healthErr),
          timestamp: new Date().toISOString(),
        }),
      );
    }

    await checkRetentionHealthForCron("/api/cron/materialize-recurring-breaks");
  }
}
