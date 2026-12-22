import "server-only";

export function unpaidBalancesEnabled(): boolean {
  return process.env.HONE_DASHBOARD_UNPAID_ENABLED === "true";
}
