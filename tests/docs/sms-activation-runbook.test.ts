import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
const ROOT = path.resolve(__dirname, "../..");
const RUNBOOK = readFileSync(path.join(ROOT, "docs/runbooks/sms-p0-activation.md"), "utf8");
function section(heading: RegExp): string {
  const start = RUNBOOK.search(heading);
  expect(start, `missing section ${heading}`).toBeGreaterThan(-1);
  const rest = RUNBOOK.slice(start + 1);
  const next = rest.search(/\n## /);
  return next === -1 ? RUNBOOK.slice(start) : RUNBOOK.slice(start, start + 1 + next);
}
const ORDER = () => section(/^## 0\. Order/m);
const APPLY = () => section(/^## 1b\. Apply and verify `0208`/m);
describe("§0 names every SMS migration with its gate", () => {
  it("every SMS migration in the repository appears in the order table", () => {
    const smsMigrations = readdirSync(path.join(ROOT, "supabase/migrations"))
      .filter((name) => /sms/i.test(name) && /^\d{4}_/.test(name))
      .map((name) => name.slice(0, 4))
      .filter((version) => Number(version) >= 206);
    expect(smsMigrations).toEqual(expect.arrayContaining(["0206", "0207", "0208"]));
    for (const version of smsMigrations) {
      expect(ORDER(), `§0 does not name ${version}`).toContain(`\`${version}\``);
    }
  });
});
describe("§1b applies and verifies 0208 before the merge", () => {
  it("is ordered before the SMS-01 merge and deploy", () => {
    expect(APPLY()).toMatch(/BEFORE the SMS-01 merge and deploy/);
  });
});
describe("the header states what is done", () => {
  it("no longer claims nothing has been done", () => {
    expect(RUNBOOK).not.toMatch(/NOTHING BELOW HAS BEEN DONE/);
    expect(RUNBOOK).toMatch(/\*\*Done:\*\*/);
    expect(RUNBOOK).toMatch(/\*\*Pending:\*\*/);
  });
});

describe("a STOP Hone could not record has a retry and a manual step", () => {
  it("names the inbound URL's 5xx retry override and the critical alert's by-hand hold", () => {
    expect(RUNBOOK).toContain("#rc=3&rp=ct,5xx");
    expect(RUNBOOK).toMatch(/Critical \(paged\)[\s\S]*record_sms_stop_holds\('<MessageSid>'/);
  });
});
