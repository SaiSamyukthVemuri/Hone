import "server-only";

export function dashboardUnpaidEnabled(): boolean {
  return process.env.HONE_DASHBOARD_UNPAID_ENABLED === "true";
}
