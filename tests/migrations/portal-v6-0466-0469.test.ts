import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Source contracts for the Client Portal V6 migrations. Behaviour is proved on a real database by
// tests/db/portal-profile-edits.db.test.ts. 0467 stays HELD: it needs 0375, which is not applied.
const read = (name: string) => readFileSync(`supabase/migrations/${name}.sql`, "utf8");
const FILES = {
  "0466": read("0466_client_reminder_preferences"),
  "0467": readFileSync("docs/held/portal-0467/0467_portal_identification_photo.sql", "utf8"),
  "0468": read("0468_studio_intake_questions"),
  "0469": read("0469_portal_profile_edits"),
};
const EVERY_ROLE = /from public, anon, authenticated, service_role;/;

describe("Client Portal V6 migrations", () => {
  it("keeps the held pair intact outside the runnable migration and recovery directories", () => {
    const down = readFileSync("docs/held/portal-0467/0467_portal_identification_photo.down.sql", "utf8");
    expect(createHash("sha256").update(FILES["0467"]).digest("hex")).toBe("3ca5f8aab20dad25b75876af6628c594dc227ec4f71b116ce9e4135189802bb9");
    expect(createHash("sha256").update(down).digest("hex")).toBe("d4f01fc5e07f4259d6660024ad7a3919b612042128662aeb5d44ad567933734e");
    expect(FILES["0467"]).toMatch(/grant execute on function public\.portal_identification_photo\([^;]+\) to service_role;/);
    for (const dir of ["supabase/migrations", "supabase/rollbacks"]) {
      expect(readdirSync(dir).filter(name => name.startsWith("0467_"))).toEqual([]);
    }
  });

  it.each(Object.entries(FILES))("%s opens its own transaction and arms lock_timeout inside it", (_, sql) => {
    expect(sql).toMatch(/^begin;$/m);
    expect(sql).toMatch(/^commit;$/m);
    expect(sql.indexOf("begin;")).toBeLessThan(sql.indexOf("set local lock_timeout = '5s'"));
  });

  it.each(Object.entries(FILES))("%s revokes from every role before granting", (_, sql) => {
    for (const revoke of sql.match(/^revoke [^;]*;/gm) ?? []) expect(revoke).toMatch(EVERY_ROLE);
    for (const grant of sql.match(/^grant [^;]*;/gm) ?? []) expect(grant).not.toMatch(/\b(public|anon)\b;?$/);
  });

  it("enables row level security on every new table", () => {
    for (const sql of Object.values(FILES)) {
      for (const [, table] of sql.matchAll(/create table (public\.\w+)/g)) {
        expect(sql).toContain(`alter table ${table} enable row level security;`);
      }
    }
  });

  it("0469 answers invalid input instead of raising", () => {
    expect(FILES["0469"]).toMatch(/returns text/);
    expect(FILES["0469"]).not.toMatch(/raise exception/);
  });
});
