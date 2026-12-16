import { spawnSync } from "node:child_process";
import { it, expect } from "vitest";
import { withoutRecordIds } from "@/lib/logging/safe-log";
import { redactOpsAlertMessage, redactOpsAlertDetails } from "@/lib/ops/redact";

const key = "x-vercel-protection-bypass";
const value = "syntheticCanary";
const url = "https://example.invalid/webhook?" + key + "=" + value;
it("withholds bypass credentials in logs, errors and alert details", () => {
  for (const text of [url, encodeURIComponent(encodeURIComponent(url)),
    key.toUpperCase() + ": " + value, "VERCEL_AUTOMATION_BYPASS_SECRET=" + value,
    "VERCEL_BYPASS_TOKEN=" + value, "/webhook?custom=" + value]) {
    const err = Object.assign(new Error(text), { [key]: value });
    const data = { nested: [{ [key]: value, text, [url]: value }] };
    expect(redactOpsAlertMessage(text)).not.toContain(value);
    expect(JSON.stringify(redactOpsAlertDetails(data))).not.toContain(value);
    const [copy, logged] = withoutRecordIds([err, data]);
    expect((copy as Error).stack).not.toContain(value);
    expect(JSON.stringify([copy, logged])).not.toContain(value);
  }
  expect(redactOpsAlertMessage("delivery failed")).toBe("delivery failed");
});

it("only emits allowlisted metadata even when provider parsing fails", () => {
  const run = (input: string) => spawnSync(process.execPath, ["scripts/webhook-summary.mjs"], { input, encoding: "utf8" });
  const ok = run(JSON.stringify({ data: [{ url, secret: value, livemode: false, status: "enabled" }], has_more: true }));
  expect(ok.status).toBe(0);
  expect(JSON.parse(ok.stdout)).toEqual({
    endpoints: [{ enabled: true, sandbox: true, hasQuery: true, hasBypass: true }], morePages: true,
  });
  const bad = run(url);
  expect(bad.status).toBe(1);
  expect(bad.stdout + bad.stderr + ok.stderr).not.toContain(value);
});
