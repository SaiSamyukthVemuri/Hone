import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (file: string) => readFileSync("supabase/" + file, "utf8");
const up = read("migrations/0636_closed_studio_refused_texts.sql");
const down = read("rollbacks/0636_closed_studio_refused_texts.down.sql");
const before = read("migrations/0623_refused_text_email_fallback.sql");
const body = (sql: string) => /function public\.take_refused_text_fallbacks\(p_limit integer\)[\s\S]*?as \$\$([\s\S]*?)\$\$;/.exec(sql)![1]!;

describe("0636", () => {
  it("runs in its own transaction with a lock limit, and ships before the app", () => {
    for (const sql of [up, down]) {
      expect(sql).toMatch(/^begin;\nset local lock_timeout = '5s';$/m);
      expect(sql.trimEnd()).toMatch(/commit;$/);
    }
    expect(up.split("\n")[0]).toBe("-- ORDER: apply this BEFORE the application change ships");
  });
  it("is the command of 0623 with one more condition, and the way back is the command of 0623", () => {
    expect(body(up).replace("s.hone_closed_at is null and ", "")).toBe(body(before));
    expect(body(up)).not.toBe(body(before));
    expect(body(down)).toBe(body(before));
    expect(up).toContain("'" + createHash("md5").update(body(before)).digest("hex") + "'");
  });
  it("only the server may call it, before and after", () => {
    for (const sql of [up, down]) {
      expect(sql).toContain("revoke all privileges on function public.take_refused_text_fallbacks(integer) from public, anon, authenticated, service_role;");
      expect(sql).toContain("grant execute on function public.take_refused_text_fallbacks(integer) to service_role;");
    }
  });
});
