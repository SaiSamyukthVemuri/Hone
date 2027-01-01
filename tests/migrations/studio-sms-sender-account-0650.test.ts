import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { BLANKET_FUNCTION_GRANT, REQUIRED_REVOKES, grantedRoles, revokedRoles } from "./helpers/grant-posture";
import { countVersion, fileForVersion } from "./helpers/migration-state";

const UP = readFileSync(`supabase/migrations/${fileForVersion("0650")}`, "utf8");
const DOWN = readFileSync("supabase/rollbacks/0650_studio_sms_sender_account.down.sql", "utf8");
const C = stripComments(UP);
const flat = C.replace(/\s+/g, " ");

describe("0650 who owns each studio's texting number at Twilio", () => {
  it("has its expected name, once", () => {
    expect(fileForVersion("0650")).toBe("0650_studio_sms_sender_account.sql");
    expect(countVersion("0650")).toBe(1);
  });
  it("opens its own transaction with lock_timeout inside it, up and down", () => {
    for (const f of [UP, DOWN]) {
      expect(f).toMatch(/^begin;$/m);
      expect(f.trimEnd().endsWith("commit;")).toBe(true);
      expect(f.indexOf("begin;")).toBeLessThan(f.indexOf("set local lock_timeout"));
    }
  });
  it.each([
    ["studio_sms_sender_account", "uuid,text", ["service_role"]],
    ["studio_twilio_account", "uuid,text", ["service_role"]],
    ["begin_studio_twilio_account", "uuid,uuid", ["service_role"]],
    ["save_studio_twilio_account", "uuid,uuid,text", ["service_role"]],
    ["note_unchecked_twilio_inbound", "text", ["service_role"]],
    ["claim_twilio_inbound_check", "", ["service_role"]],
    ["finish_twilio_inbound_check", "text,timestamptz", ["service_role"]],
    ["unrecorded_twilio_messages", "text[]", ["service_role"]],
    ["set_studio_twilio_account_state", "uuid,text", []],
    ["studio_sms_senders_account_guard", "", []],
  ] as const)("%s is revoked from all four roles by name and granted only to %s callers", (name, args, granted) => {
    expect(revokedRoles(C, name, args)).toEqual(REQUIRED_REVOKES);
    expect(grantedRoles(C, name, args)).toEqual(granted);
    expect(C).not.toMatch(BLANKET_FUNCTION_GRANT);
  });
  it("adds nullable columns with no default, so the application in production goes on inserting", () => {
    const [alter] = flat.match(/alter table public\.studio_sms_senders [^;]+;/) ?? [""];
    for (const column of ["account_owner", "account_sid", "account_country"]) expect(alter).toContain(`add column ${column} text,`);
    expect(alter).not.toMatch(/not null,|default/);
  });
  it("grants the table and the columns to nobody, and takes a sender's owner from no caller", () => {
    expect(flat).toContain("revoke all on table public.studio_twilio_accounts from public, anon, authenticated, service_role;");
    expect(flat).toContain("alter table public.studio_twilio_accounts enable row level security;");
    expect(C).not.toMatch(/grant [^;]*\bon (table )?public\./);
    expect(C).not.toMatch(/p_(account_)?(owner|country)\b/);
  });
  it("only a number held when it is applied becomes the older account's, whatever its country or state", () => {
    const [fill] = flat.match(/update public\.studio_sms_senders [^;]+;/g) ?? [""];
    expect(fill).toContain("set account_owner = 'legacy'");
    expect(fill).toMatch(/where s\.phone_number_sid is not null;$/);
  });
  it("switches 0191's guard off for that one statement only, and refuses to commit without it", () => {
    expect(flat.match(/(disable|enable) trigger \w+/g)).toEqual(["disable trigger studio_sms_senders_transition_guard", "enable trigger studio_sms_senders_transition_guard"]);
    expect(flat).toMatch(/disable trigger studio_sms_senders_transition_guard; update public\.studio_sms_senders [^;]+; alter table public\.studio_sms_senders enable trigger/);
    expect(flat).toContain("tgname = 'studio_sms_senders_transition_guard' and tgenabled = 'O'");
  });
  it("stores no key", () => {
    expect(flat).not.toMatch(/auth_token|access_token|secret text/);
  });
  it("checks itself before committing", () => {
    expect(UP.indexOf("0650 self-check")).toBeGreaterThan(UP.lastIndexOf("grant execute on function"));
    expect(UP.indexOf("0650 self-check")).toBeLessThan(UP.lastIndexOf("commit;"));
  });
  it("the way back refuses before it drops anything", () => {
    expect(DOWN.search(/^lock table/m)).toBeLessThan(DOWN.indexOf("do $$"));
    expect(DOWN).toMatch(/^lock table/m);
    expect(DOWN.indexOf("0650 rollback refused")).toBeGreaterThan(0);
    expect(DOWN.indexOf("0650 rollback refused")).toBeLessThan(DOWN.search(/^drop /m));
  });
});
