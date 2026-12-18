export const sentryCronMonitorsOn = (): boolean => process.env.HONE_SENTRY_CRON_MONITORS === "1";
export const opsAlertSentryOn = (): boolean => process.env.HONE_OPS_ALERT_SENTRY === "1";
export const silentFailureSignalsOn = (): boolean => process.env.HONE_SILENT_FAILURE_SIGNALS === "1";
