import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (file: string) => readFileSync("supabase/" + file, "utf8");
const up = read("migrations/0637_studio_access_notices.sql");
const down = read("rollbacks/0637_studio_access_notices.down.sql");
const before = read("migrations/0607_terms_notice.sql");
const body = (sql: string) => /function public\.claim_studio_message\(p_message uuid default null\)[\s\S]*?as \$\$([\s\S]*?)\$\$;/.exec(sql)![1]!;

describe("0637", () => {
  it("runs in its own transaction with a lock limit, and ships before the app", () => {
    for (const sql of [up, down]) {
      expect(sql).toMatch(/^begin;\nset local lock_timeout = '5s';$/m);
      expect(sql.trimEnd()).toMatch(/commit;$/);
    }
    expect(up.split("\n")[0]).toBe("-- ORDER: apply this BEFORE the application change ships");
  });
  it("adds one rule to the claim of 0607, and the way back is the claim of 0607", () => {
    const added = /  -- An email about access that is no longer true[\s\S]*?ended_at is null\);\n/.exec(body(up))![0];
    expect(body(up).replace(added, "")).toBe(body(before));
    expect(body(down)).toBe(body(before));
    expect(up).toContain("'" + createHash("md5").update(body(before)).digest("hex") + "'");
  });
});
