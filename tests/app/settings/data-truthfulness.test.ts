import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
const REPO = path.resolve(__dirname, "../../..");
const read = (p: string) => readFileSync(path.join(REPO, p), "utf8");
const DATA_ACTIONS = read("app/(app)/settings/data/actions.ts");
describe("#4b — the manifest does not overclaim completeness", () => {
  const ACTIONS = DATA_ACTIONS;
  it("the manifest separates rows-exported from source-side checks", () => {
    expect(ACTIONS).toMatch(/files: manifestCounts/);
    expect(ACTIONS).toMatch(/source_count_checks/);
    expect(ACTIONS).not.toMatch(/completeness_checks:/);
  });
  it("a failed count query reads as 'unavailable', never as verified", () => {
    expect(ACTIONS).toMatch(/"unavailable"/);
    expect(ACTIONS).toMatch(/unavailable_reason/);
    expect(ACTIONS).not.toMatch(/verified: c\.expected !== null/);
  });
});
describe("#8 — the Terms do not describe automated Hone subscription billing as live", () => {
  it("the subscription census assumption is still true", async () => {
    const { execSync } = await import("node:child_process");
    const hits = execSync(
      `grep -rlE "subscriptions\\.create|stripe_subscription|customer\\.subscription|invoice\\.payment_failed" app lib || true`,
      { cwd: REPO, encoding: "utf8" },
    ).trim();
    expect(hits, "subscription machinery appeared; revisit Terms section 8").toBe("");
  });
});
describe("#9 — reminder scheduler: proven runtime and unproven ownership stay separate claims", () => {
  const CRON_DOC = read("docs/08_EMAIL_SMS_AND_CRON.md");
  const CURRENT_STATE = read("docs/production/current-state.md");
  it("the two claims are stated separately, not merged", () => {
    expect(CRON_DOC).toMatch(/PROVEN RUNTIME FACTS/);
    expect(CRON_DOC).toMatch(/OPERATOR \/ HUMAN FACTS STILL TO VERIFY/);
  });
  it("the runtime evidence is dated and attributed to a production SHA", () => {
    expect(CRON_DOC).toMatch(/2026-08-12/);
    expect(CRON_DOC).toMatch(/773dbc7008b5/);
    for (const stamp of ["23:00:19Z", "23:15:10Z", "23:30:14Z"]) {
      expect(CRON_DOC).toContain(stamp);
    }
  });
  it("the objective verification checklist still covers every operator fact", () => {
    for (const item of [
      /owner named|primary account owner/i,
      /Backup owner/i,
      /single enabled job|exactly one enabled reminder job/i,
      /CRON_SECRET/,
      /Alert owner|alerting ownership named/i,
      /Reminder scheduler.{0,40}Healthy/i,
    ]) {
      expect(CRON_DOC).toMatch(item);
    }
  });
  it("no ownership fact is recorded as verified", () => {
    const register =
      CRON_DOC.match(
        /#### Scheduler ownership register[\s\S]*?Never record a credential/,
      )?.[0] ?? "";
    expect(register).not.toBe("");
    expect(register).toMatch(/☐ unverified/);
    expect(register).not.toMatch(/☑|\[x\]/i);
  });
  it("current-state does not overclaim: runtime proven, ownership unattested", () => {
    expect(CURRENT_STATE).toMatch(/production operation PROVEN 2026-08-12/i);
    expect(CURRENT_STATE).toMatch(/ownership (still )?unverified|ownership unattested/i);
    expect(CURRENT_STATE).not.toMatch(/reminder delivery is verified in production/i);
  });
});
