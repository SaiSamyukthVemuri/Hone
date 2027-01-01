import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { REQUIRED_REVOKES, grantedRoles, revokedRoles } from "./helpers/grant-posture";
import { countVersion, fileForVersion } from "./helpers/migration-state";

const sql = (path: string) => stripComments(readFileSync(path, "utf8"));
const UP = sql(`supabase/migrations/${fileForVersion("0721")}`);
const DOWN = sql("supabase/rollbacks/0721_sms_landline_blocks.down.sql");
const OF_0449 = sql(`supabase/migrations/${fileForVersion("0449")}`);
const body = (code: string, name: string) => new RegExp(`function public\\.${name}\\([\\s\\S]*?\\$\\$[\\s\\S]*?\\$\\$;`).exec(code)?.[0];

describe("0721 no further text to a landline", () => {
  it("is one file in its own transaction, with the lock limit inside, up and down", () => {
    expect(countVersion("0721")).toBe(1);
    for (const code of [UP, DOWN]) expect(code.trim()).toMatch(/^begin;\s+set local lock_timeout = '5s';[\s\S]*commit;$/);
  });
  it("only the server may ask whether a number is a landline", () => {
    expect(revokedRoles(UP, "sms_destination_is_landline", "uuid,text")).toEqual(REQUIRED_REVOKES);
    expect(grantedRoles(UP, "sms_destination_is_landline", "uuid,text")).toEqual(["service_role"]);
  });
  it.each(["record_sms_destination_block", "sms_destination_blocked"])("the way back writes %s exactly as 0449 has it", (name) => {
    expect(body(OF_0449, name)).toBeTruthy();
    expect(body(DOWN, name)).toBe(body(OF_0449, name));
    expect(body(UP, name)).not.toBe(body(OF_0449, name));
  });
  it("touches no consent or opt-out field", () => {
    expect(UP).not.toMatch(/sms_consent_at|sms_opted_out_at|sms_opt_out/);
  });
});
