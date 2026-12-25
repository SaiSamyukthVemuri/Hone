import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { planPublishDay } from "@/scripts/set-policy-publish-day.mjs";

const pages = readFileSync("lib/legal/policy-dates.ts", "utf8");
const version = (kind: string, day: string) => `create or replace function public.current_${kind}_version()\nas $$ select '${day}'::text $$;\n`;
const migration = "is distinct from '2026-05-22'\n" + version("terms", "2026-12-24") + version("privacy", "2026-12-24");
const plan = (over: Partial<Parameters<typeof planPublishDay>[0]> = {}) =>
  planPublishDay({ day: "2027-03-02", today: "2027-03-01", pending: true, pages, migration, ...over });

describe("one command moves the publish day of the Terms", () => {
  it("moves the pages and both saved versions together, and names the hold day 31 days later", () => {
    const next = plan();
    expect(next.pages).toContain('POLICY_PUBLISHED_ON: string = "2027-03-02";');
    expect(next.migration!.match(/select '2027-03-02'::text/g)).toHaveLength(2);
    expect(next.hold).toBe("2027-04-02");
  });

  it("changes nothing else in either file", () => {
    const next = plan();
    const back = planPublishDay({ day: "2099-01-01", today: "2027-03-01", pending: true, pages: next.pages, migration: next.migration });
    const direct = plan({ day: "2099-01-01" });
    expect([back.pages, back.migration]).toEqual([direct.pages, direct.migration]);
    expect(next.migration).toContain("is distinct from '2026-05-22'");
  });

  it("moves the pages alone while the tree has no 0596", () => {
    expect(plan({ migration: null, pending: false })).toMatchObject({ hold: "2027-04-02", migration: null });
  });

  it.each([
    ["a day that is not real", { day: "2027-02-30" }, "Not a real day"],
    ["no day", { day: "" }, "Not a real day"],
    ["a day that has passed", { day: "2027-02-28" }, "has passed"],
    ["an applied 0596", { pending: false }, "is applied and must not change"],
    ["a 0596 in another shape", { migration: "select 1;" }, "nothing was changed"],
  ])("refuses %s", (_name, over, message) => {
    expect(() => plan(over)).toThrow(message);
  });
});
