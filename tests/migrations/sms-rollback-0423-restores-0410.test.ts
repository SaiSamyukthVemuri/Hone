import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const read = (p: string) => readFileSync(p, "utf8");
const MIGRATION_0410 = read("supabase/migrations/0410_sms_stop_start_ledger.sql");
const ROLLBACK_0423 = read("supabase/rollbacks/0423_studio_sms_sender_for_send.down.sql");
const normalize = (sql: string) =>
  sql
    .split("\n")
    .map((line) => line.replace(/--.*$/, ""))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
function definitions(sql: string): Map<string, string> {
  const out = new Map<string, string>();
  const re = /create or replace function public\.([a-z_0-9]+)\(/g;
  for (let m = re.exec(sql); m; m = re.exec(sql)) {
    const end = sql.indexOf("\n$$;", m.index);
    expect(end, `no end for ${m[1]}`).toBeGreaterThan(m.index);
    out.set(m[1]!, normalize(sql.slice(m.index, end + 4)));
  }
  return out;
}
describe("0423's rollback puts back 0410 exactly as it stands in this tree", () => {
  const restored = definitions(ROLLBACK_0423);
  const current = definitions(MIGRATION_0410);
  it("it recreates the five ledger functions 0423 replaces", () => {
    expect([...restored.keys()].sort()).toEqual(
      ["record_sms_keyword", "record_sms_provider_stop", "sms_keyword_events_guard", "sms_send_permission_facts", "sms_stop_event_state"].sort(),
    );
  });
  for (const name of ["record_sms_keyword", "record_sms_provider_stop", "sms_keyword_events_guard", "sms_send_permission_facts", "sms_stop_event_state"]) {
    it(`${name}: the rollback's body equals 0410's (comments and whitespace ignored)`, () => {
      expect(current.get(name)).toBeDefined();
      expect(restored.get(name)).toBe(current.get(name));
    });
  }
});
