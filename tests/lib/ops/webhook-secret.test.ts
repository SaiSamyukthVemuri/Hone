import { spawnSync } from "node:child_process";
import { afterEach, describe, it, expect, vi } from "vitest";
import { withoutRecordIds } from "@/lib/logging/safe-log";
import { logInternalError } from "@/lib/logging/internal-error-log";
import { redactOpsAlertMessage, redactOpsAlertDetails } from "@/lib/ops/redact";
import { redactCredentials } from "@/lib/logging/webhook-secret";

const key = "x-vercel-protection-bypass";
const value = "syntheticCanary";
const url = "https://example.invalid/webhook?" + key + "=" + value;
const stripeKeys = ["sk_" + "live_", "rk_" + "test_", "whsec_"].map((p) => p + "Zx9" + value);

function leakForms(secret: string): string[] {
  return [
    "https://example.invalid/webhook?" + key + "=" + secret,
    encodeURIComponent(encodeURIComponent("https://example.invalid/webhook?" + key + "=" + secret)),
    key + "%3D" + secret,
    key + "+%3D+" + secret,
    key + "&#61;" + secret,
    "VERCEL_BYPASS_TOKEN&#x3D;" + secret,
    key.toUpperCase() + ": " + secret,
    "'" + key + "': '" + secret + "'",
    '{\\"' + key + '\\":\\"' + secret + '\\"}',
    key + " = " + secret,
    key + ":\n    " + secret,
    "VERCEL_AUTOMATION_BYPASS_SECRET=" + secret,
    "VERCEL_BYPASS_TOKEN=" + secret,
    "VERCEL_PROTECTION_BYPASS: " + secret,
    "/webhook?custom=" + secret,
  ];
}

it("withholds bypass credentials in logs, errors and alert details", () => {
  for (const text of leakForms(value)) {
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

it("withholds Stripe secret keys and webhook signing secrets in safeLog", () => {
  for (const secret of stripeKeys) {
    const [logged] = withoutRecordIds([{ message: "Stripe rejected " + secret, raw: { detail: secret } }]);
    expect(JSON.stringify(logged)).not.toContain(value);
    expect(redactOpsAlertMessage("Stripe rejected " + secret)).not.toContain(value);
  }
});

describe("keeps useful diagnostics readable", () => {
  const readable = [
    "VERCEL_AUTOMATION_BYPASS_SECRET is not set",
    "STRIPE_WEBHOOK_SECRET is not set",
    "stripe webhook? delivery retried for endpoint https://example.invalid/api/stripe/webhook",
    "Set " + key + " on the staging webhook before replaying events",
    "Invalid API Key provided: sk_test_****abcd",
  ];
  it.each(readable)("%s", (text) => {
    expect(redactOpsAlertMessage(text)).toBe(text);
    expect(withoutRecordIds([text])).toEqual([text]);
  });
  it("redacts only the value and keeps the parameter name", () => {
    expect(redactOpsAlertMessage("retry /api/stripe/webhook?" + key + "=" + value + " failed")).toBe(
      "retry /api/stripe/webhook?" + key + "=[redacted] failed",
    );
    expect(withoutRecordIds([{ [key]: value, route: "/api/stripe/webhook" }])).toEqual([
      { [key]: "[Redacted]", route: "/api/stripe/webhook" },
    ]);
  });
});

describe("redactCredentials stays linear", () => {
  const adversarial = [
    "webhook".repeat(15_000),
    "webhooks/" + "a".repeat(100_000),
    ("x-vercel-protection-bypass" + "%3D").repeat(3_500),
  ];
  it.each(adversarial.map((text, i) => [i, text] as const))("input %i of 100 KB finishes under 50 ms", (_i, text) => {
    redactCredentials("warm webhook?x=1");
    const start = performance.now();
    redactCredentials(text);
    expect(performance.now() - start).toBeLessThan(50);
  });
});

describe("logInternalError", () => {
  afterEach(() => vi.restoreAllMocks());
  it("redacts credentials on both the JSON and the fallback path", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const circular: Record<string, unknown> = { [key]: value, message: "failed " + stripeKeys[0] };
    circular.self = circular;
    logInternalError("stripe_webhook_failed", { message: "bad " + stripeKeys[2], url });
    logInternalError("stripe_account_failed", circular);
    expect(spy).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(spy.mock.calls)).not.toContain(value);
    expect(String(spy.mock.calls[0]![0])).toContain("stripe_webhook_failed");
    expect(JSON.stringify(spy.mock.calls[1])).toContain("stripe_account_failed");
  });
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
