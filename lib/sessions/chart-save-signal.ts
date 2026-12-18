import "server-only";
import { after } from "next/server";
import { recordOpsAlert, type OpsAlertInput } from "@/lib/ops/alerts";
import { silentFailureSignalsOn } from "@/lib/ops/monitoring-flags";

const DB_ERROR = /^[0-9A-Z]{5}$|^PGRST[0-9]{3}$/;

export function chartSaveFailureAlert(code: string): OpsAlertInput {
  return {
    severity: "warning",
    event: "chart_save_failed",
    message: "A chart save failed with an unexpected database error.",
    route: null,
    safeDetails: { db_error: DB_ERROR.test(code) ? code : "unknown" },
  };
}

export function reportChartSaveFailure(code: string): void {
  if (!silentFailureSignalsOn()) return;
  const alert = chartSaveFailureAlert(code);
  try {
    after(() => recordOpsAlert(alert).catch(() => undefined));
  } catch {
    void recordOpsAlert(alert).catch(() => undefined);
  }
}
