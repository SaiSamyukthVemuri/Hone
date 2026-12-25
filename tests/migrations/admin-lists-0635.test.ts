import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isRepoMax } from "./helpers/migration-state";

const up = readFileSync("supabase/migrations/0635_admin_lists.sql", "utf8");
const down = readFileSync("supabase/rollbacks/0635_admin_lists.down.sql", "utf8");

describe("0635", () => {
  it("is the newest migration, in its own transaction with a lock limit", () => {
    expect(isRepoMax("0635")).toBe(true);
    expect(up).toMatch(/^begin;\nset local lock_timeout = '5s';$/m);
    expect(up.trimEnd()).toMatch(/commit;$/);
  });
  it("only reads, and only the server may call it", () => {
    const code = up.replace(/^--.*$/gm, "");
    expect(code).not.toMatch(/\b(insert|update|delete|alter|create table)\b/i);
    for (const fn of ["hone_support_overview(text, integer)", "hone_texting_records()", "hone_studio_card_volume(boolean, timestamptz, timestamptz)"]) {
      expect(up).toContain(`revoke all on function public.${fn} from public, anon, authenticated, service_role;`);
      expect(up).toContain(`grant execute on function public.${fn} to service_role;`);
      expect(down).toContain(`drop function public.${fn};`);
    }
  });
  it("never returns a provider id or a purchase claim", () => expect(up.replace(/^--.*$/gm, "")).not.toMatch(/_sid\b|claim|_lease/));
});
