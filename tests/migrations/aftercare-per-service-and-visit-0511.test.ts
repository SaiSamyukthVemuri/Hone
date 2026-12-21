import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { countVersion, fileForVersion } from "./helpers/migration-state";

// 0511: source contract. Behaviour is proved on a real database by tests/db/aftercare-per-service-and-visit.db.test.ts.
const up = readFileSync("supabase/migrations/0511_aftercare_per_service_and_visit.sql", "utf8");
const down = readFileSync("supabase/rollbacks/0511_aftercare_per_service_and_visit.down.sql", "utf8");
const FN = "set_postcare_visit_override(uuid, uuid, uuid, text, boolean)";
const RELEASE = "release_postcare_claim(uuid, uuid, timestamptz)";

describe("0511 aftercare per service and per visit", () => {
  it("keeps exactly one 0511 migration", () => {
    expect(countVersion("0511")).toBe(1);
    expect(fileForVersion("0511")).toBe("0511_aftercare_per_service_and_visit.sql");
  });
  it("orders its apply before the application and wraps both directions in a transaction", () => {
    expect(up.split("\n").slice(0, 3).join("\n")).toContain("-- ORDER: apply this BEFORE the application change ships");
    for (const sql of [up, down]) {
      expect(sql).toMatch(/^begin;\nset local lock_timeout = '5s';/m);
      expect(sql.trimEnd().endsWith("commit;")).toBe(true);
    }
  });
  it("adds only nullable columns with no default, so no existing row changes", () => {
    const adds = [...up.matchAll(/add column ([a-z_]+) ([a-z ]+?)[,;]/g)].map((m) => [m[1], m[2].trim()]);
    expect(adds).toEqual([
      ["postcare_aftercare_text", "text"],
      ["postcare_auto_send", "boolean"],
      ["postcare_override_text", "text"],
      ["postcare_skipped_at", "timestamptz"],
    ]);
  });
  it("makes the visit command service-role only", () => {
    expect(up).toContain(`revoke execute on function public.${FN}\n  from public, anon, authenticated;`);
    expect(up).toContain(`grant execute on function public.${FN}\n  to service_role;`);
    expect(up).toContain(`revoke execute on function public.${RELEASE}\n  from public, anon, authenticated;`);
    expect(up).toContain(`grant execute on function public.${RELEASE}\n  to service_role;`);
    expect([...up.matchAll(/^grant /gm)]).toHaveLength(2);
    expect(up).toMatch(/security definer\nset search_path = pg_catalog, pg_temp/);
  });
  it("rolls back only when no service or visit holds its own setting", () => {
    expect(down).toContain("raise exception 'Services hold their own aftercare settings");
    expect(down).toContain("raise exception 'Visits hold their own aftercare settings");
    expect(down).toContain(`drop function public.${FN};`);
    expect(down).toContain(`drop function public.${RELEASE};`);
  });
});
