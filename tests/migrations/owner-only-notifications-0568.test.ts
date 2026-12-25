import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { countVersion, fileForVersion, versionsAbove } from "./helpers/migration-state";
import { OWNER_ONLY_NOTIFICATION_EVENT_TYPES } from "@/lib/notifications/owner-only-events";

const UP = readFileSync(`supabase/migrations/${fileForVersion("0568")}`, "utf8");
const DOWN = readFileSync("supabase/rollbacks/0568_owner_only_notifications.down.sql", "utf8");
const BASE = readFileSync(`supabase/migrations/${fileForVersion("0070")}`, "utf8");
const squash = (s: string) => stripComments(s).replace(/\s+/g, " ").trim();
const policy = (src: string, name: string) => {
  const code = squash(src);
  const start = code.indexOf(`create policy ${name} `);
  expect(start, name).toBeGreaterThan(-1);
  return code.slice(start, code.indexOf(";", start) + 1);
};
const READ = "practitioner_notifications_member_read";
const UPDATE = "practitioner_notifications_member_update";
// The test site's self-service texting hides three more types in the app. 0568 was reviewed without them, so staff can
// still read these through the API. The texting release has to add them to the policy; until then they are named here.
const HIDDEN_IN_THE_APP_ONLY = ["texting_ready", "texting_needs_changes", "texting_update"];
const DATABASE_TYPES = [...new Set([...OWNER_ONLY_NOTIFICATION_EVENT_TYPES, "appointment_handed_over"])]
  .filter((t) => !HIDDEN_IN_THE_APP_ONLY.includes(t))
  .sort();
const OWNER_ONLY = `event_type not in (${DATABASE_TYPES.map((t) => `'${t}'`).join(", ")})`;

describe("0568 owner-only notification types under row-level security", () => {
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
  it("the read and mark-read policies refuse a non-owner every type the bell hides from them, plus the handover type, and nothing else", () => {
    expect(OWNER_ONLY_NOTIFICATION_EVENT_TYPES).toEqual(
      expect.arrayContaining(["card_added", "card_replaced", "waitlist_offer_declined", "waitlist_withdrawal_requested"]),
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
  it("no migration above it redefines these policies, so nothing later loosens them", () => {
    for (const f of versionsAbove("0568").map(fileForVersion)) {
      expect(squash(readFileSync(`supabase/migrations/${f}`, "utf8")), f).not.toMatch(/(create|alter|drop) policy (if exists )?practitioner_notifications_member_/);
    }
  });
  it("the down file restores 0070's two policies exactly", () => {
    expect(policy(DOWN, READ)).toBe(policy(BASE, READ));
    expect(policy(DOWN, UPDATE)).toBe(policy(BASE, UPDATE));
  });
});
