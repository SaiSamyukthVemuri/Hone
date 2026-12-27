import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const files = (pattern: string) => {
  try {
    return execFileSync("grep", ["-rlE", pattern, "app", "components", "lib", "instrumentation-client.ts", "--include=*.ts", "--include=*.tsx"], { encoding: "utf8" }).trim().split("\n").sort();
  } catch {
    return [];
  }
};

describe("optional tracking has one way out per tool, and each asks first", () => {
  it.each([
    ['["\']posthog-js["\']', ["lib/analytics/posthog-browser.ts"]],
    ['["\']@vercel/analytics["\']', ["lib/analytics/public-event.ts"]],
    ['["\']@vercel/(analytics|speed-insights)/', ["app/_components/SafeAnalytics.tsx"]],
  ])("only one file loads %s", (pattern, expected) => {
    expect(files(pattern)).toEqual(expected);
    for (const f of expected) expect(readFileSync(f, "utf8")).toContain('browserMayRun("analytics")');
  });
  it("the notice and the page tools are on public pages only, never in the app, the portal, booking or token pages", () => {
    expect(files("<PrivacyNotice />")).toEqual(["app/_components/marketing/primitives.tsx", "app/signup/page.tsx"]);
    const tools = files("<SafeAnalytics />");
    expect(tools).toContain("app/pricing/page.tsx");
    for (const f of tools) expect(f).toMatch(/^app\/(page|(pricing|demo|electrolysis-software|features|resources)\/.*page|_components\/PolicyLayout)\.tsx$/);
  });
  it("Hone's choice is not read by a studio's own booking marketing", () => {
    expect(files("tracking-consent").filter((f) => f.startsWith("app/book") || f.includes("meta"))).toEqual([]);
  });
});
