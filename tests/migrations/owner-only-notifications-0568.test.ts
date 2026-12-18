import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { countVersion, fileForVersion, isRepoMax } from "./helpers/migration-state";
import { OWNER_ONLY_NOTIFICATION_EVENT_TYPES } from "@/lib/notifications/owner-only-events";

const UP = readFileSync(`supabase/migrations/${fileForVersion("0568")}`, "utf8");
const DOWN = readFileSync("supabase/rollbacks/0568_owner_only_notifications.down.sql", "utf8");
const BASE = readFileSync(`supabase/migrations/${fileForVersion("0560")}`, "utf8");
const squash = (s: string) => stripComments(s).replace(/\s+/g, " ").trim();
const policy = (src: string, name: string) => {
  const code = squash(src);
  const start = code.indexOf(`create policy ${name} `);
  expect(start, name).toBeGreaterThan(-1);
  return code.slice(start, code.indexOf(";", start) + 1);
};
const READ = "practitioner_notifications_member_read";
const UPDATE = "practitioner_notifications_member_update";
const OWNER_ONLY = `event_type not in (${[...OWNER_ONLY_NOTIFICATION_EVENT_TYPES].sort().map((t) => `'${t}'`).join(", ")})`;

describe("0568 owner-only notification types under row-level security", () => {
  it("is the repository maximum while nothing sits above it", () => {
    expect(isRepoMax("0568")).toBe(true);
  });
  it("says it must be applied before the application change ships", () => {
    expect(UP.split("\n").slice(0, 6)).toContain("-- ORDER: apply this BEFORE the application change ships");
  });
  it("is one file that opens its own transaction and arms lock_timeout inside it, up and down", () => {
    expect(countVersion("0568")).toBe(1);
    for (const f of [UP, DOWN]) {
      expect(f).toMatch(/^begin;$/m);
      expect(f).toMatch(/^commit;$/m);
      expect(f.indexOf("begin;")).toBeLessThan(f.indexOf("set local lock_timeout"));
    }
  });
  it("the read and mark-read policies keep every owner-only type the bell hides from non-owners, and nothing else", () => {
    expect(OWNER_ONLY_NOTIFICATION_EVENT_TYPES).toEqual(
      expect.arrayContaining(["card_added", "card_replaced", "waitlist_offer_declined", "waitlist_withdrawal_requested", "appointment_handed_over"]),
    );
    const guard = `public.is_studio_member(studio_id) and (${OWNER_ONLY} or public.is_studio_owner(studio_id))`;
    expect(policy(UP, READ)).toBe(
      `create policy ${READ} on public.practitioner_notifications for select to authenticated using ( ${guard} );`,
    );
    expect(policy(UP, UPDATE)).toBe(
      `create policy ${UPDATE} on public.practitioner_notifications for update to authenticated using ( ${guard} ) with check ( ${guard} );`,
    );
  });
  it("changes only those two policies", () => {
    const code = squash(UP);
    expect(code.match(/create policy /g)).toHaveLength(2);
    expect(code).not.toMatch(/create (or replace )?(function|table|index|trigger|view)|alter table|grant |revoke |insert |update public|delete /);
  });
  it("the down file restores 0560's two policies exactly", () => {
    expect(policy(DOWN, READ)).toBe(policy(BASE, READ));
    expect(policy(DOWN, UPDATE)).toBe(policy(BASE, UPDATE));
  });
});
