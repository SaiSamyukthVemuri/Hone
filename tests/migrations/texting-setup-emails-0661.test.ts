import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { BLANKET_FUNCTION_GRANT, REQUIRED_REVOKES, grantedRoles, revokedRoles } from "./helpers/grant-posture";
import { countVersion, fileForVersion } from "./helpers/migration-state";

const UP = readFileSync(`supabase/migrations/${fileForVersion("0661")}`, "utf8");
const DOWN = readFileSync("supabase/rollbacks/0661_texting_setup_emails.down.sql", "utf8");
const C = stripComments(UP);

describe("0661 the quick look for waiting numbers, and the emails about setting up texts", () => {
  it("is there once, under its expected name", () => {
    expect(fileForVersion("0661")).toBe("0661_texting_setup_emails.sql");
    expect(countVersion("0661")).toBe(1);
  });
  it("opens its own transaction with lock_timeout inside it, up and down", () => {
    for (const f of [UP, DOWN]) {
      expect(f).toMatch(/^begin;$/m);
      expect(f.trimEnd().endsWith("commit;")).toBe(true);
      expect(f.indexOf("begin;")).toBeLessThan(f.indexOf("set local lock_timeout"));
    }
  });
  it.each([
    ["studio_made_after", "uuid,text", []],
    ["studio_sms_waiting_sweep_batch", "integer", ["service_role"]],
    ["studio_texting_emails_due", "uuid,text[]", []],
    ["claim_studio_texting_email", "uuid,text[]", ["service_role"]],
    ["finish_studio_texting_email", "uuid,uuid,boolean", ["service_role"]],
    ["stop_studio_texting_reminders", "uuid", ["service_role"]],
    ["studio_texting_reminders_state", "uuid", ["service_role"]],
  ] as const)("%s is revoked from all four roles by name and granted only to %s callers", (name, args, granted) => {
    expect(revokedRoles(C, name, args)).toEqual(REQUIRED_REVOKES);
    expect(grantedRoles(C, name, args)).toEqual(granted);
    expect(C).not.toMatch(BLANKET_FUNCTION_GRANT);
  });
  it("changes no table, function or trigger that exists, and activates nothing itself", () => {
    expect(C).not.toMatch(/alter table public\.(?!studios_made_before|studio_texting_emails)/);
    expect(C).not.toMatch(/create or replace|create trigger|drop /);
    expect(C).not.toMatch(/(update|insert into) public\.studio_sms_(senders|sender_registrations)/);
  });
});
