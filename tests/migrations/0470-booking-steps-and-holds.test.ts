import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { countVersion, fileForVersion } from "./helpers/migration-state";

// Source contract for 0470. Behaviour (holds, the race, sign-up links, purge, grants) is proved on a real
// database by tests/db/booking-holds.db.test.ts.
const sql = readFileSync("supabase/migrations/0470_booking_steps_and_holds.sql", "utf8");
const down = readFileSync("supabase/rollbacks/0470_booking_steps_and_holds.down.sql", "utf8");
const COMMANDS = [
  "consume_portal_signup_link(text)",
  "create_public_booking_hold(uuid, uuid, uuid, timestamptz, uuid)",
  "release_public_booking_hold(uuid, uuid)",
  "confirm_public_booking_hold(uuid, uuid, text, text, text, text, boolean)",
  "portal_signup_retention_references()",
  "unbooked_portal_signups_eligible_for_purge(integer, integer)",
];

describe("0470 booking steps and holds", () => {
  it("says it applies before the app ships, and opens its own transaction with lock_timeout inside it", () => {
    expect(sql).toMatch(/^-- ORDER: apply this BEFORE the application change ships$/m);
    expect(sql).toMatch(/^begin;$/m);
    expect(sql).toMatch(/^commit;$/m);
    expect(sql.indexOf("begin;")).toBeLessThan(sql.indexOf("set local lock_timeout = '5s'"));
  });

  it("keeps every command to the service role: revoked by name from every role, then granted only to it", () => {
    for (const fn of COMMANDS) {
      expect(sql).toContain(`revoke all on function public.${fn} from public, anon, authenticated, service_role;`);
      expect(sql).toContain(`grant execute on function public.${fn} to service_role;`);
    }
    for (const grant of sql.match(/^grant [^;]*;/gm) ?? []) expect(grant).toMatch(/ to service_role;$/);
  });

  it("enables row level security on both new tables, and the rollout flag defaults off", () => {
    expect(sql).toContain("alter table public.client_portal_signup_links enable row level security;");
    expect(sql).toContain("alter table public.public_booking_holds enable row level security;");
    expect(sql).toMatch(/booking_steps_v6_enabled boolean not null default false/);
  });

  it("ships no deletion of sign-ups and no schedule: retention is eligibility only while deletion is disabled", () => {
    expect(sql).not.toMatch(/delete\s+from\s+public\.clients/i);
    expect(sql).not.toMatch(/purge_unbooked_portal_signups/);
    expect(sql).not.toMatch(/cron\.schedule/);
  });

  it("has a rollback that removes what it adds", () => {
    for (const name of ["public_booking_holds", "client_portal_signup_links", "booking_steps_v6_enabled", "awaiting_first_booking", ...COMMANDS.map((c) => c.split("(")[0])]) {
      expect(down).toContain(name);
    }
  });

  it("keeps booking steps and holds as the only source migration at 0470", () => {
    expect(countVersion("0470")).toBe(1);
    expect(fileForVersion("0470")).toBe("0470_booking_steps_and_holds.sql");
  });
});
