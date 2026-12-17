import "server-only";

export function dashboardDismissalsEnabled(): boolean {
  return process.env.HONE_DASHBOARD_DISMISSALS_ENABLED === "true";
}
