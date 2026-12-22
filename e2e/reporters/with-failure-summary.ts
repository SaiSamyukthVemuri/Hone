import path from "node:path";
import type { PlaywrightTestConfig, ReporterDescription } from "@playwright/test";

const REPORTER = path.join(__dirname, "failure-summary.ts");

/** Adds the failure summary to whatever reporters the config already names. It never replaces one. */
export function withFailureSummary<T extends PlaywrightTestConfig>(config: T): T {
  const named = config.reporter ?? "list";
  const reporters: ReporterDescription[] = typeof named === "string" ? [[named]] : [...named];
  return { ...config, reporter: [...reporters, [REPORTER]] };
}
