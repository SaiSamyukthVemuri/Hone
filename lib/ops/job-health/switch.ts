export function jobHealthAlertsOn(): boolean {
  return process.env.HONE_JOB_HEALTH_ALERTS_ENABLED === "true";
}
