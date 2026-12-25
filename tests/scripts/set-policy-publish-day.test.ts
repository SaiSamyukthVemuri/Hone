import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { planPublishDay } from "@/scripts/set-policy-publish-day.mjs";
import { fileForVersion } from "../migrations/helpers/migration-state";

const pages = readFileSync("lib/legal/policy-dates.ts", "utf8");
const migration = readFileSync("supabase/migrations/" + fileForVersion("0596"), "utf8");
const plan = (over: Partial<Parameters<typeof planPublishDay>[0]> = {}) =>
  planPublishDay({ day: "2027-03-02", today: "2027-03-01", pending: true, pages, migration, ...over });

describe("one command moves the publish day of the Terms", () => {
  it("moves the pages and both saved versions together, and names the hold day 31 days later", () => {
    const next = plan();
    expect(next.pages).toContain('POLICY_PUBLISHED_ON: string = "2027-03-02";');
    expect(next.migration.match(/select '2027-03-02'::text/g)).toHaveLength(2);
    expect(next.hold).toBe("2027-04-02");
  });

  it("changes nothing else in either file", () => {
    const next = plan();
    const back = planPublishDay({ day: "2099-01-01", today: "2027-03-01", pending: true, pages: next.pages, migration: next.migration });
    const direct = plan({ day: "2099-01-01" });
    expect([back.pages, back.migration]).toEqual([direct.pages, direct.migration]);
    expect(next.migration).toContain("is distinct from '2026-05-22'");
  });

  it("takes a draft to its publish day, and never sets a draft", () => {
    const draft = { pages: pages.replace(/(POLICY_PUBLISHED_ON: string = ")[^"]*/, "$1draft-2027-02-01"), migration: migration.replace(/select '[^']*'::text/g, "select 'draft-2027-02-01'::text") };
    const next = plan(draft);
    expect(next.pages + next.migration).not.toContain("draft-2027");
    expect(() => plan({ ...draft, day: "draft-2027-03-02" })).toThrow("Not a real day");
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
