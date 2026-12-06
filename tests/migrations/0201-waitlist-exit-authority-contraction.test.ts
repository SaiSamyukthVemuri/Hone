import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileForVersion } from "./helpers/migration-state";

const ROOT = path.resolve(__dirname, "../..");
const VERSION = "0201";
const FILE = fileForVersion(VERSION);
const SQL_BYTES = readFileSync(path.join(ROOT, "supabase/migrations", FILE));
const SQL = SQL_BYTES.toString("utf8");

describe("0201 and the application layer agree about what Close can answer", () => {
  const ACTION = readFileSync(
    path.join(ROOT, "app/(app)/settings/waitlist/actions.ts"),
    "utf8",
  );
  const UNION = ACTION.slice(
    ACTION.indexOf("type CloseUnbookedInvitationResult"),
    ACTION.indexOf("const CLOSE_REFUSALS"),
  );

  it("every code this migration can return is declared by the action", () => {
    const body = SQL.slice(SQL.indexOf("function public.close_unbooked"));
    const fn = body.slice(0, body.indexOf("$$;"));
    const returned = new Set([...fn.matchAll(/return '([a-z_]+)'/g)].map((m) => m[1]));
    expect(returned.size, "the command returns nothing at all").toBeGreaterThan(0);
    const OWNER = new Set(["not_owner", "not_a_member", "invalid_input"]);
    for (const code of returned) {
      if (OWNER.has(code)) continue;
      expect(UNION, `the action does not declare ${code}`).toContain(`"${code}"`);
    }
    expect(
      UNION,
      "the propagated authority codes are no longer referenced",
    ).toContain("OwnerResolutionResult");
  });

  it("and the action declares NOTHING this migration cannot return", () => {
    const body = SQL.slice(SQL.indexOf("function public.close_unbooked"));
    const fn = body.slice(0, body.indexOf("$$;"));
    const returned = new Set([...fn.matchAll(/return '([a-z_]+)'/g)].map((m) => m[1]));
    const declared = [...UNION.matchAll(/"([a-z_]+)"/g)].map((m) => m[1]);
    const owner = new Set(["not_owner", "not_a_member", "invalid_input"]);
    for (const code of declared) {
      if (owner.has(code)) continue;
      expect(
        returned.has(code),
        `the action declares ${code}, which this command can never return`,
      ).toBe(true);
    }
  });

  it("the close action treats exactly ONE code as success", () => {
    const call = ACTION.slice(ACTION.indexOf("closeUnbookedWaitlistInvitationAction"));
    expect(call.slice(0, call.indexOf("});"))).toMatch(/successCode:\s*"closed"/);
  });
});
