import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
const DIR = path.join(process.cwd(), "app/(app)/financials/analytics");
const read = (f: string) => readFileSync(path.join(DIR, f), "utf8");
const SCREENS = ["overview-screen.tsx", "clients-screen.tsx", "waitlist-screen.tsx", "analytics-tabs.tsx"];
describe("HON-109 analytics controls acknowledge a press", () => {
  for (const file of SCREENS) {
    it(`${file}: no plain navigating anchor and no native GET form`, () => {
      const src = read(file);
      const anchors = [...src.matchAll(/<a\b[^>]*>/g)].map((m) => m[0]);
      const offenders = anchors.filter((a) => !/export\.csv/.test(a));
      expect(offenders).toEqual([]);
      expect(src).not.toMatch(/<form\b/);
    });
  }
  it("the period form and the capacity form are PendingGetForm with a pending-aware submit", () => {
    expect(read("overview-screen.tsx")).toMatch(/<PendingGetForm[\s\S]*<PendingSubmit[\s\S]*<\/PendingGetForm>/);
    const w = read("waitlist-screen.tsx");
    expect(w).toMatch(/<PendingGetForm[\s\S]*<PendingButton[\s\S]*<\/PendingGetForm>/);
  });
  it("PendingGetForm keeps a real GET form and navigates inside a transition (no artificial delay)", () => {
    const src = readFileSync(path.join(process.cwd(), "components/pending-get-form.tsx"), "utf8");
    expect(src).toMatch(/method="get"/);
    expect(src).toMatch(/useTransition/);
    expect(src.match(/setTimeout/g)).toHaveLength(1);
    expect(src).toMatch(/window\.setTimeout\(clear, NATIVE_PENDING_MAX_MS\)/);
  });
  it("the Statements month picker acknowledges a press but keeps the browser's own GET submission (HON-100 Back/Forward restore)", () => {
    const chrome = readFileSync(path.join(process.cwd(), "app/(app)/financials/statements/statements-chrome.tsx"), "utf8");
    expect(chrome).toMatch(/<PendingGetForm native /);
    expect(chrome).not.toMatch(/<form\b/);
    const gf = readFileSync(path.join(process.cwd(), "components/pending-get-form.tsx"), "utf8");
    expect(gf).toMatch(/if \(native\) \{[\s\S]*?setNativePending\(true\);[\s\S]*?return;/);
    expect(gf).not.toMatch(/if \(native\) \{[\s\S]*?if \(pending\) event\.preventDefault\(\);[\s\S]*?return;/);
    expect(gf).toMatch(/pageshow/);
  });
  it("PendingButton also reflects a GET form's pending state", () => {
    expect(readFileSync(path.join(process.cwd(), "components/pending-button.tsx"), "utf8")).toMatch(/usePendingGetForm\(\)/);
  });
  it("the keying lives in ONE place: PendingGetForm keys its <form> on the full applied address, and no screen carries its own key (Codex P2 x2)", () => {
    const form = readFileSync(path.join(process.cwd(), "components/pending-get-form.tsx"), "utf8");
    expect(form).toMatch(/<form key=\{appliedAddress\}/);
    const code = form.replace(/^\s*\/\/.*$/gm, "").replace(/\s\/\/ .*$/gm, "");
    expect(code).toMatch(/useContext\(PathnameContext\)/);
    expect(code).toMatch(/useContext\(SearchParamsContext\)/);
    expect(code).not.toMatch(/usePathname\(|useSearchParams\(/);
    for (const f of ["overview-screen.tsx", "waitlist-screen.tsx"]) expect(read(f), f).not.toMatch(/<PendingGetForm key=/);
  });
  it("the feedback e2e selects a Period option that exists and does not swallow the rejection (Codex P1)", () => {
    const spec = readFileSync(path.join(process.cwd(), "e2e/hon109-analytics-feedback.spec.ts"), "utf8");
    expect(spec).not.toMatch(/getByLabel\("Period"\)/);
    const m = spec.match(/locator\('select\[name="period"\]'\)\.selectOption\("([a-z_]+)"\)(\.catch)?/);
    expect(m, "a Period selectOption call").not.toBeNull();
    expect(m![2], "no .catch swallowing the failure").toBeUndefined();
    const offered = [...read("overview-screen.tsx").matchAll(/PERIOD_LABELS[^=]*= \{([^}]*)\}/g)][0][1];
    expect(offered).toContain(`${m![1]}:`);
  });
});
