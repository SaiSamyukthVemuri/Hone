import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";

const desktop = [
  "analytics.show", "analytics.tab", "calendar.drawer.desktop", "calendar.drawer.narrow",
  "calendar.slot", "chart.view", "dashboard.details", "navigation.keyboard.pending",
  "navigation.reduced-motion.pending", "portal.slot.desktop", "portal.slot.ipad-810",
  "portal.slot.mobile-390", "profile.pending", "search.mobile.pending", "settings.pending", "setup.timezone",
];
const logs = [
  ...desktop.map((action) => `2026-12-28T02:47:25.9308263Z HON109 chromium ${action} 29.7`),
  ...["mobile-control", "mobile-iphone"].flatMap((project) => [
    `HON109 ${project} calendar.checkout-dialog 32.5`,
    `HON109 ${project} calendar.reopen-dialog 49`,
  ]),
];

function check(lines: string[]) {
  const run = spawnSync(process.execPath, ["scripts/check-interaction-feedback.mjs"], {
    encoding: "utf8", input: lines.join("\r\n"),
  });
  expect(run.stderr).toBe("");
  const report = JSON.parse(run.stdout);
  expect(run.status).toBe(report.passed ? 0 : 1);
  return report;
}

describe("HON-109 feedback log budget", () => {
  it("keeps samples below 100 ms even when display rounding would reach 100", () => {
    const report = check(["unrelated output", ...logs, "HON109 chromium chart.view \x1b[33m99.97\x1b[39m"]);
    expect(report.passed).toBe(true);
    expect(report.results).toContainEqual(expect.objectContaining({
      action: "chart.view", count: 2, p50: 29.7, p95: 99.97, max: 99.97, misses: 0, unverified: 0,
    }));
  });

  it("does not hide outliers behind a passing p95 or a successful retry", () => {
    const report = check([...logs, "HON109 chromium chart.view 100", "HON109 chromium chart.view 104.5",
      ...Array(40).fill("HON109 chromium chart.view 32")]);
    expect(report.passed).toBe(false);
    expect(report.results).toContainEqual(expect.objectContaining({ action: "chart.view", p95: 32, max: 104.5, misses: 2 }));
  });

  it("keeps missing signals separate from measured results", () => {
    const invalid = ["signal-timeout", "already-set", "no-sample", "NaN", "-4", "12ms"];
    const report = check([...logs, ...invalid.map((value) => `HON109 chromium setup.timezone ${value}`)]);
    expect(report.passed).toBe(false);
    expect(report.results).toContainEqual(expect.objectContaining({ action: "setup.timezone", count: 1, unverified: 6 }));
  });

  it("fails closed on an absent lane, empty input or unrecognized probe", () => {
    expect(check(logs.slice(0, -1)).passed).toBe(false);
    expect(check([]).passed).toBe(false);
    expect(check([...logs, "HON109 chromium extra 25"])).toMatchObject({ passed: false, unknown: 1 });
  });

  it("checks total feedback time even when dispatch and layout are recorded separately", () => {
    const fast = "HON109 chromium dashboard.details 40.4 dispatch 2.3 layout 20.1";
    const slow = "HON109 chromium dashboard.details 120.6 dispatch 103.1 layout 105.9";
    expect(check([...logs, fast]).passed).toBe(true);
    const report = check([...logs, fast, slow]);
    expect(report.passed).toBe(false);
    expect(report.results).toContainEqual(expect.objectContaining({
      action: "dashboard.details", count: 3, misses: 1, unverified: 0, max: 120.6,
      breakdownCount: 2, maxDispatch: 103.1, maxLayout: 105.9,
    }));
  });

  it("rejects malformed and out-of-order timing records", () => {
    const bad = ["dispatch 1", "dispatch 10 layout 2", "dispatch 1 layout 45", "dispatch 2 layout 3 extra", "x 2 y 3"];
    const report = check([...logs, ...bad.map(x => `HON109 chromium chart.view 41 ${x}`)]);
    expect(report.results).toContainEqual(expect.objectContaining({ action: "chart.view", unverified: 5, count: 1 }));
  });
});
