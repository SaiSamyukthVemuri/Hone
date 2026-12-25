import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isRepoMax } from "./helpers/migration-state";

const up = readFileSync("supabase/migrations/0634_issue_history.sql", "utf8");
const down = readFileSync("supabase/rollbacks/0634_issue_history.down.sql", "utf8");

describe("0634", () => {
  it("is the newest migration, in its own transaction with a lock limit", () => {
    expect(isRepoMax("0634")).toBe(true);
    expect(up).toMatch(/^begin;\nset local lock_timeout = '5s';$/m);
    expect(up.trimEnd()).toMatch(/commit;$/);
  });
  it("never deletes an alert, and only the server may read or call", () => {
    expect(up).not.toMatch(/delete from public\.ops_alerts/);
    expect(up).toMatch(/alter table public\.hone_issue_actions enable row level security;\nrevoke all on public\.hone_issue_actions from public, anon, authenticated, service_role;/);
    for (const fn of ["resolve_hone_issue(text, uuid[], text, uuid, text)", "reopen_hone_issue(uuid, text, uuid, text)"]) {
      expect(up).toContain(`revoke all on function public.${fn} from public, anon, authenticated;`);
      expect(up).toContain(`grant execute on function public.${fn} to service_role;`);
      expect(down).toContain(`drop function public.${fn};`);
    }
  });
  it("the way back stops while history exists", () => expect(down).toMatch(/if exists \(select 1 from public\.hone_issue_actions\) then raise exception/));
});
