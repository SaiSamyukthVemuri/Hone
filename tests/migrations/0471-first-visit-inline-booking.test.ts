import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { countVersion, fileForVersion } from "./helpers/migration-state";

// Source contract for 0471. Behaviour (isolated identity, refusals, reuse, policies, scope) is proved on a
// real database by tests/db/first-visit-inline-booking.db.test.ts.
const sql = readFileSync("supabase/migrations/0471_first_visit_inline_booking.sql", "utf8");
const down = readFileSync("supabase/rollbacks/0471_first_visit_inline_booking.down.sql", "utf8");
const GRANTED = [
  "booking_card_requirement_met(uuid, uuid, uuid)",
  "start_first_visit_booking(uuid, uuid, uuid, timestamptz, text, text, text, text, timestamptz, text)",
];

describe("0471 first-visit inline booking", () => {
  it("says it applies before the app ships, and opens its own transaction with lock_timeout inside it", () => {
    expect(sql).toMatch(/^-- ORDER: apply this BEFORE the application change ships$/m);
    expect(sql).toMatch(/^begin;$/m);
    expect(sql).toMatch(/^commit;$/m);
    expect(sql.indexOf("begin;")).toBeLessThan(sql.indexOf("set local lock_timeout = '5s'"));
  });

  it("keeps every command to the service role, and the steps check internal as in 0470", () => {
    for (const fn of GRANTED) {
      expect(sql).toContain(`revoke all on function public.${fn} from public, anon, authenticated, service_role;`);
      expect(sql).toContain(`grant execute on function public.${fn} to service_role;`);
    }
    expect(sql).toContain("revoke all on function public.client_booking_steps_pending(uuid, uuid) from public, anon, authenticated, service_role;");
    expect(sql).not.toMatch(/grant execute on function public\.client_booking_steps_pending/);
    for (const grant of sql.match(/^grant [^;]*;/gm) ?? []) expect(grant).toMatch(/ to service_role;$/);
  });

  it("defaults every studio and session to today's behaviour", () => {
    expect(sql).toMatch(/booking_card_policy text not null default 'disabled'/);
    expect(sql).toMatch(/set booking_card_policy = 'required'[\s\S]*ph\.require_card_on_file[\s\S]*stripe_livemode is null[\s\S]*bool_or\(m\.require_card_on_file\)/);
    expect(sql).toMatch(/booking_intake_policy text not null default 'before_confirmation'/);
    expect(sql).toMatch(/scope text not null default 'full'/);
    expect(sql).toMatch(/check \(\(scope = 'booking'\) = \(booking_hold_id is not null\)\)/);
  });

  it("never claims an existing client: a colliding address is kept only as pending_email", () => {
    expect(sql).toMatch(/when unique_violation/);
    expect(sql).toMatch(/pending_email/);
    expect(sql).not.toMatch(/delete\s+from\s+public\.clients/i);
    expect(sql).not.toMatch(/update\s+public\.clients\s+set\s+email[\s\S]{0,80}where\s+email/i);
  });

  it("has a rollback that removes what it adds and restores the 0470 steps check", () => {
    for (const name of ["start_first_visit_booking", "booking_card_requirement_met", "booking_hold_id", "scope", "pending_email", "first_visit_isolated_at", "booking_requirement", "booking_intake_policy", "booking_card_policy"]) {
      expect(down).toContain(name);
    }
    expect(down).toContain("create or replace function public.client_booking_steps_pending(p_studio_id uuid, p_client_id uuid)");
  });

  it("keeps first-visit inline booking as the only source migration at 0471", () => {
    expect(countVersion("0471")).toBe(1);
    expect(fileForVersion("0471")).toBe("0471_first_visit_inline_booking.sql");
  });
});
