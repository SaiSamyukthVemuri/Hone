import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error -- a plain .mjs operator script with no type declarations
import { parseRehearsalArgs, releaseMigrations, stopCopy } from "../../scripts/rehearse-texting-continuity.mjs";
import { EXPECTED, EXPECTED_WAITLIST, RELEASE, US_STUDIO_TEXTS, type Stage } from "../db/rehearsal/texting-continuity/expected";
import { RECOVERY, ROLLBACK, runbookSql } from "../db/rehearsal/texting-continuity/runbook-sql";

const LOCAL = { E2E_SUPABASE_URL: "http://127.0.0.1:57701", HONE_LOCAL_DB_URL: "postgresql://postgres:postgres@127.0.0.1:57702/postgres" };

describe("the texting rehearsal", () => {
  it("runs only against a stack on this machine", () => {
    const argv = ["--today", "/a/today", "--out", "/a/out"];
    expect(parseRehearsalArgs(argv, LOCAL)).toEqual({ today: "/a/today", out: "/a/out" });
    expect(parseRehearsalArgs(argv, { ...LOCAL, HONE_LOCAL_DB_URL: "postgresql://postgres:x@db.example.com:5432/postgres" }).error).toMatch(/refused/);
    expect(parseRehearsalArgs(argv, { ...LOCAL, E2E_SUPABASE_URL: "https://project.example.com" }).error).toMatch(/refused/);
    expect(parseRehearsalArgs(argv, {}).error).toMatch(/required/);
    expect(parseRehearsalArgs(["--out", "/a/out"], LOCAL).error).toMatch(/--today/);
  });
  it("applies what the new checkout adds, in order", () => {
    expect(releaseMigrations(["0001_a.sql"], ["0003_c.sql", "0001_a.sql", "0002_b.sql", "README.md"])).toEqual(["0002_b.sql", "0003_c.sql"]);
  });
  it("puts the first release before the rest, also when the application that is live already carries its files", () => {
    const names = ["0409_a.sql", "0429_b.sql", "0507_c.sql", "0731_d.sql", "0736_e.sql"];
    const order = ["0409_a.sql", "0731_d.sql", "0429_b.sql", "0736_e.sql", "0507_c.sql"];
    expect(releaseMigrations([], names)).toEqual(order);
    expect(releaseMigrations(["0409_a.sql", "0731_d.sql"], names)).toEqual(order);
  });
  it("repeats only the STOP copy of 0410", () => {
    const copy = stopCopy(readFileSync("supabase/migrations/0410_sms_stop_start_ledger.sql", "utf8"));
    expect(copy).toMatch(/^insert into public\.sms_keyword_events [^;]*;$/);
    expect(copy).toContain("not exists");
    expect(() => stopCopy("begin; commit;")).toThrow(/no longer holds/);
  });
  it("keeps the files that need paused reminder workers for the end", () => {
    const names = ["0409_a.sql", "0507_b.sql", "0736_c.sql", "0737_d.sql", "0738_e.sql", "0740_f.sql"];
    expect(releaseMigrations([], names)).toEqual(["0409_a.sql", "0736_c.sql", "0507_b.sql", "0737_d.sql", "0738_e.sql", "0740_f.sql"]);
  });
  it("runs each recovery statement as the runbook prints it", () => {
    expect(runbookSql(RECOVERY.count)).toMatch(/^(with|select)\b/i);
    expect(runbookSql(RECOVERY.find, { start: "2026-12-22T06:00:00Z" })).toContain("2026-12-22T06:00:00Z");
    expect(runbookSql(RECOVERY.hold, { MessageSid: "SM1" })).toContain("record_sms_stop_holds('SM1'");
    expect(() => runbookSql(RECOVERY.find)).toThrow(/still has/);
    expect(() => runbookSql("a heading the runbook does not have")).toThrow(/no longer says/);
  });
  it("runs the two statements an operator needs before going back as the runbook prints them", () => {
    expect(runbookSql(ROLLBACK.still_on)).toMatch(/^select\b/i);
    const off = runbookSql(ROLLBACK.turn_off, { "studio id": "S1" });
    for (const choice of ["send_confirmation_sms", "send_24h_sms_reminders", "send_2h_sms_reminders", "send_waitlist_invitation_sms"]) expect(off).toContain(`${choice} = false`);
    expect(off).toMatch(/where id = 'S1'$/);
  });
  it("never expects a US studio's text on the older application", () => {
    const back = (Object.keys(US_STUDIO_TEXTS) as Stage[]).filter((stage) => RELEASE[stage] === "today");
    expect(back.map((stage) => US_STUDIO_TEXTS[stage])).toEqual([0]);
  });
  it("never expects a text to someone who said no", () => {
    for (const [stage, people] of Object.entries(EXPECTED)) expect([stage, people.no_consent, people.stopped]).toEqual([stage, 0, 0]);
    for (const [stage, people] of Object.entries(EXPECTED_WAITLIST)) expect([stage, people.answered_no]).toEqual([stage, 0]);
  });
});
