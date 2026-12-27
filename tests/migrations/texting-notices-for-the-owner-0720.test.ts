import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { countVersion, fileForVersion, isRepoMax, migrationFiles } from "./helpers/migration-state";
import { OWNER_ONLY_NOTIFICATION_EVENT_TYPES } from "@/lib/notifications/owner-only-events";

const READ = "practitioner_notifications_member_read";
const UPDATE = "practitioner_notifications_member_update";
const sql = (path: string) => stripComments(readFileSync(path, "utf8")).replace(/\s+/g, " ").trim();
const UP = sql(`supabase/migrations/${fileForVersion("0720")}`);
const DOWN = sql("supabase/rollbacks/0720_texting_notices_for_the_owner.down.sql");
const OF_0568 = sql(`supabase/migrations/${fileForVersion("0568")}`);
const policy = (code: string, name: string) => new RegExp(`create policy ${name} [^;]*;`).exec(code)?.[0];
const touches = /(create|alter|drop) policy [^;]*\bon (public\.)?practitioner_notifications\b/;

describe("0720 the owner's notices include those about setting up texts", () => {
  it("is one file in its own transaction, with the lock limit inside, up and down", () => {
    expect(countVersion("0720")).toBe(1);
    expect(isRepoMax("0720")).toBe(true);
    for (const code of [UP, DOWN]) expect(code).toMatch(/^begin; set local lock_timeout = '5s'; .* commit;$/);
  });
  it("the newest file that writes these policies has exactly the application's list, plus the handover type", () => {
    const newest = migrationFiles().filter((f) => touches.test(sql(`supabase/migrations/${f}`))).sort().at(-1)!;
    const code = sql(`supabase/migrations/${newest}`);
    const types = [...new Set([...OWNER_ONLY_NOTIFICATION_EVENT_TYPES, "appointment_handed_over"])].sort().map((t) => `'${t}'`).join(", ");
    const guard = `public.is_studio_member(studio_id) and (event_type not in (${types}) or public.is_studio_owner(studio_id))`;
    expect(policy(code, READ), newest).toBe(`create policy ${READ} on public.practitioner_notifications for select to authenticated using ( ${guard} );`);
    expect(policy(code, UPDATE), newest).toBe(`create policy ${UPDATE} on public.practitioner_notifications for update to authenticated using ( ${guard} ) with check ( ${guard} );`);
  });
  it("starts only from the policies of 0568, and the way back writes exactly those", () => {
    expect(UP.indexOf("0720 stops")).toBeLessThan(UP.indexOf("drop policy"));
    expect(UP.indexOf("0720 stops")).toBeGreaterThan(0);
    for (const name of [READ, UPDATE]) expect(policy(DOWN, name)).toBe(policy(OF_0568, name));
  });
});
