import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { countVersion, fileForVersion } from "./helpers/migration-state";

const up = readFileSync("supabase/migrations/0512_notification_channel_modes.sql", "utf8");
const down = readFileSync("supabase/rollbacks/0512_notification_channel_modes.down.sql", "utf8");
const FLAGS = ["confirmation_email_fallback", "reminder_24h_email_fallback", "reminder_2h_email_fallback"];

describe("0512 notification channel modes", () => {
  it("keeps exactly one 0512 migration", () => {
    expect(countVersion("0512")).toBe(1);
    expect(fileForVersion("0512")).toBe("0512_notification_channel_modes.sql");
  });
  it("orders its apply before the application and wraps both directions in a transaction", () => {
    expect(up.split("\n").slice(0, 3).join("\n")).toContain("-- ORDER: apply this BEFORE the application change ships");
    for (const sql of [up, down]) {
      expect(sql).toMatch(/^begin;\nset local lock_timeout = '5s';/m);
      expect(sql.trimEnd().endsWith("commit;")).toBe(true);
    }
  });
  it("adds every fallback flag off, so no studio changes behaviour", () => {
    for (const flag of FLAGS) expect(up).toContain(`add column ${flag} boolean not null default false`);
    for (const k of ["24h", "2h"]) {
      expect(up).toContain(`add column sms_reminder_${k}_fallback_due_at timestamptz`);
      expect(up).toContain(`add column sms_reminder_${k}_fallback_starts_at timestamptz`);
    }
  });
  it("touches no existing column default and writes no row outside the command", () => {
    expect(up).not.toMatch(/alter column/i);
    expect(up.replace(/\$\$[\s\S]*?\$\$/g, "")).not.toMatch(/^\s*(update|insert into|delete from)\s/im);
  });
  it("allows a fallback only while both of its channels are on", () => {
    expect(up).toContain("check (not confirmation_email_fallback or (send_confirmation_emails and send_confirmation_sms))");
    expect(up).toContain("check (not reminder_24h_email_fallback or (send_24h_reminders and send_24h_sms_reminders))");
    expect(up).toContain("check (not reminder_2h_email_fallback or (send_2h_reminders and send_2h_sms_reminders))");
  });
  it("adds one service-role command, and no policy", () => {
    expect([...up.matchAll(/create (?:or replace )?function public\.([a-z_]+)/g)].map((m) => m[1])).toEqual(["mark_reminder_email_fallback_due"]);
    expect(up).toContain("security definer\nset search_path = pg_catalog, pg_temp");
    expect(up).toContain("revoke execute on function public.mark_reminder_email_fallback_due(uuid, text, timestamptz) from public, anon, authenticated, service_role;");
    expect([...up.matchAll(/^grant [^;]+;$/gm)].map((m) => m[0])).toEqual([
      "grant execute on function public.mark_reminder_email_fallback_due(uuid, text, timestamptz) to service_role;",
    ]);
    expect(up).not.toMatch(/create policy/i);
  });
  it("stamps a fallback only for a confirmed appointment whose studio chose it, once per start time", () => {
    for (const k of ["24h", "2h"]) {
      expect(up).toContain(`and s.reminder_${k}_email_fallback`);
      expect(up).toContain(`sms_reminder_${k}_fallback_starts_at = p_starts_at`);
      expect(up).toContain(`and a.sms_reminder_${k}_fallback_starts_at is distinct from p_starts_at;`);
    }
    expect(up.match(/and a\.status = 'confirmed'/g)).toHaveLength(2);
  });
  it("stamps only while the appointment still starts at the time the caller evaluated", () => {
    expect(up).toContain("p_starts_at      timestamptz");
    expect(up).toContain("or p_starts_at is null");
    expect(up.match(/and a\.starts_at = p_starts_at/g)).toHaveLength(2);
    expect(up).not.toMatch(/fallback_starts_at = a\.starts_at/);
    expect(down).toContain("drop function public.mark_reminder_email_fallback_due(uuid, text, timestamptz);");
  });
  it("rollback refuses while any studio uses a fallback", () => {
    expect(down.indexOf("raise exception")).toBeLessThan(down.indexOf("drop column"));
    for (const flag of FLAGS) expect(down).toContain(flag);
    for (const k of ["24h", "2h"]) expect(down).toContain(`drop column sms_reminder_${k}_fallback_starts_at`);
  });
});
