import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { POLICY_CORRECTED_ON } from "@/lib/legal/policy-dates";
import { correctionMissing, onlyTheDayDiffers, planPrivacyDay, planPublishDay, privacyDayProblem } from "@/scripts/set-policy-publish-day.mjs";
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
    ["a day before the correction", { day: "2026-11-22", today: "2026-11-22" }, "must not be older than the correction"],
    ["an applied 0596", { pending: false }, "is applied and must not change"],
    ["a 0596 in another shape", { migration: "select 1;" }, "nothing was changed"],
  ])("refuses %s", (_name, over, message) => {
    expect(() => plan(over)).toThrow(message);
  });
});

describe("the correction is public before the version that names it", () => {
  const kept = readFileSync("app/privacy/2026-11-22-corrected/page.tsx", "utf8");
  const main = kept.replace('<PreviousVersionNote current="/privacy" />', "").replace("lastUpdated={POLICY_CORRECTED_ON}", "lastUpdated={LAST_UPDATED}").replaceAll("{POLICY_CORRECTED_ON}", "{LAST_UPDATED}") + '\n';
  const page = (text: string) => [{ name: "privacy", main: 'const LAST_UPDATED = "' + POLICY_CORRECTED_ON + '";' + text, kept }];
  it("lets the same words pass, however the day is written", () => {
    expect(correctionMissing(page(main))).toBeNull();
  });
  it("stops while main still has the version before, and when its words are others", () => {
    expect(correctionMissing([{ name: "privacy", main: readFileSync("app/privacy/2026-11-22/page.tsx", "utf8"), kept }])).toContain("does not have the correction");
    expect(correctionMissing(page(main.replace("May 22", "May 23").replace("privacy@hone.care", "help@hone.care")))).toContain("other words");
  });
});

describe("the Privacy Policy and the SMS Terms get the later day of the texting release", () => {
  const sql = readFileSync("supabase/migrations/" + fileForVersion("0664"), "utf8");
  const back = readFileSync("supabase/rollbacks/0664_privacy_version_of_the_texting_release.down.sql", "utf8");
  const privacy = (over: Partial<Parameters<typeof planPrivacyDay>[0]> = {}) =>
    planPrivacyDay({ day: "2027-03-09", today: "2027-03-05", pending: true, pages: plan().pages, migration: sql, rollback: back, ...over });

  it("moves the page's day and both days of 0664 together, and leaves the Terms where they are", () => {
    const next = privacy();
    expect(next.pages).toContain('POLICY_PUBLISHED_ON: string = "2027-03-02";');
    expect(next.pages).toContain('PRIVACY_PUBLISHED_ON: string = "2027-03-09";');
    expect(next.migration.match(/v_terms_day constant text := '2027-03-02';/g)).toHaveLength(2);
    expect(next.migration.match(/v_texting_day constant text := '2027-03-09';/g)).toHaveLength(2);
    expect(next.rollback).toContain("select '2027-03-02'::text");
    expect(next.migration + next.rollback).not.toMatch(/'draft-2/);
    expect(next.hold).toBe("2027-04-09");
  });

  it.each([
    ["a day that is not real", { day: "2027-02-30" }, "Not a real day"],
    ["a day that has passed", { day: "2027-03-04" }, "has passed"],
    ["the day of the Terms", { day: "2027-03-02", today: "2027-03-01" }, "must be later"],
    ["Terms without a day", { pages: pages.replace(/(POLICY_PUBLISHED_ON: string = ")[^"]*/, "$1draft-2027-02-01") }, "no publish day yet"],
    ["an applied 0664", { pending: false }, "is applied and must not change"],
    ["a 0664 in another shape", { migration: "select 1;" }, "nothing was changed"],
  ])("refuses %s", (_name, over, message) => {
    expect(() => privacy(over)).toThrow(message);
  });

  it("lets the texting release go only on the day its pages and 0664 name", () => {
    const set = privacy();
    expect(privacyDayProblem({ today: "2027-03-09", pages: set.pages, migration: set.migration })).toBeNull();
    expect(privacyDayProblem({ today: "2027-03-10", pages: set.pages, migration: set.migration })).toContain("earlier than the release");
    expect(privacyDayProblem({ today: "2027-03-08", pages: set.pages, migration: set.migration })).toContain("has not come yet");
    expect(privacyDayProblem({ today: "2027-03-09", pages: set.pages, migration: sql })).toContain("0664 names another day");
  });

  it("another day of texting needs no second full run", () => {
    const one = privacy(), other = privacy({ day: "2027-04-20" });
    const files = (now: typeof one) => [
      { file: "lib/legal/policy-dates.ts", tested: one.pages, now: now.pages },
      { file: "supabase/migrations/" + fileForVersion("0664"), tested: one.migration, now: now.migration },
      { file: "supabase/rollbacks/0664_privacy_version_of_the_texting_release.down.sql", tested: one.rollback, now: now.rollback },
    ];
    expect(onlyTheDayDiffers(files(other))).toBeNull();
    expect(onlyTheDayDiffers(files({ ...other, migration: other.migration + "select 1;" }))).toContain("differs in more than the publish day");
  });
});

describe("a changed day needs no second full run", () => {
  const DATES = "lib/legal/policy-dates.ts", SAVED = "supabase/migrations/" + fileForVersion("0596"), SNAPSHOT = "supabase/schema-snapshot.json";
  const snapshot = readFileSync(SNAPSHOT, "utf8");
  const published = pages.replace(/(PRIVACY_PUBLISHED_ON: string = ")[^"]*/, "$1" + "2027-05-01");
  const one = plan({ pages: published }), other = plan({ day: "2027-04-09", pages: published });
  const files = [
    { file: DATES, tested: one.pages, now: other.pages }, { file: SAVED, tested: one.migration, now: other.migration },
    { file: SNAPSHOT, tested: snapshot, now: snapshot.replace(/"sha256": "[0-9a-f]+"/, `"sha256": "${"a".repeat(64)}"`) },
  ];
  it("counts the run when only the day differs", () => {
    expect(onlyTheDayDiffers(files)).toBeNull();
    expect(onlyTheDayDiffers([])).toBeNull();
    const corrected = files[0].now.replace(/(CORRECTED_DAY: string = ")[^"]*/, "$12027-03-01");
    expect(corrected).not.toBe(files[0].now);
    expect(onlyTheDayDiffers([{ ...files[0], now: corrected }])).toBeNull();
  });
  it.each([
    ["another file", [...files, { file: "app/terms/page.tsx", tested: "a", now: "b" }]],
    ["another number of notice days", [{ ...files[0], now: files[0].now.replace("NOTICE_DAYS = 31", "NOTICE_DAYS = 1") }]],
    ["another line in 0596", [{ ...files[1], now: files[1].now + "select 1;" }]],
    ["another table", [{ ...files[2], now: snapshot.replace('"tables": [', '"tables": ["x",') }]],
  ])("refuses %s", (_name, changed) => expect(onlyTheDayDiffers(changed)).toContain("differs in more than the publish day"));
  it("refuses a run that was made on a draft", () => {
    const draft = one.pages.replace(/(POLICY_PUBLISHED_ON: string = ")[^"]*/, "$1draft-2027-03-02");
    expect(onlyTheDayDiffers([{ ...files[0], tested: draft }])).toContain("a draft");
  });
});
