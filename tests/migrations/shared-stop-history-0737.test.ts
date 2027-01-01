import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const prior = readFileSync("supabase/migrations/0458_studio_sms_toll_free_approval.sql", "utf8");
const up = readFileSync("supabase/migrations/0737_shared_stop_history.sql", "utf8");
const down = readFileSync("supabase/rollbacks/0737_shared_stop_history.down.sql", "utf8");

function carry(sql: string) {
  const start = sql.indexOf("create or replace function public.sms_carry_shared_stops(p_sender_id uuid)");
  const open = sql.indexOf("as $$", start);
  const close = sql.indexOf("$$;", open);
  if (start < 0 || open < start || close < open) throw new Error("Missing carry function");
  const body = sql.slice(open + 5, close);
  const before = body.indexOf("  -- Appointment sends claim the appointment");
  const after = body.indexOf("  -- Keyword writers wait");
  if (before < 0 || after < before) throw new Error("Missing history condition");
  return {
    definition: sql.slice(start, close + 3),
    fingerprint: createHash("md5").update(body).digest("hex"),
    outside: body.slice(0, before) + body.slice(after),
    history: body.slice(before, after),
  };
}

describe("0737 shared STOP carry", () => {
  it("only changes history eligibility and restores 0458 byte-for-byte", () => {
    expect(carry(down).definition).toBe(carry(prior).definition);
    expect(carry(up).outside).toBe(carry(prior).outside);
    const { history } = carry(up);
    expect(history).toContain("m.provider_message_sid is not null or m.status = 'unknown'");
    expect(history).toMatch(/m.status = 'claimed' and m.purpose in \('waitlist_invitation', 'waitlist_join_acknowledgement',\s*'appointment_cancellation', 'appointment_reschedule'\)/);
    expect(history).toContain("greatest(a.sms_confirmation_send_attempts, a.sms_reminder_24h_send_attempts, a.sms_reminder_2h_send_attempts) > 0");
    expect(history).toContain("d.studio_id = v_studio and d.channel = 'sms'");
  });

  it.each([
    { name: "apply", source: prior, sql: up },
    { name: "reverse", source: up, sql: down },
  ])("$name pins input and output and never invokes the carry or grants access", ({ source, sql }) => {
    const { definition, fingerprint } = carry(sql);
    const [before, after] = sql.split(definition);
    expect(before).toContain(`pg_catalog.md5(p.prosrc) = '${carry(source).fingerprint}'`);
    expect(after).toContain(`pg_catalog.md5(p.prosrc) = '${fingerprint}'`);
    for (const guard of [before, after]) {
      expect(guard).toContain("p.prosecdef and p.proconfig = array['search_path=pg_catalog, pg_temp']");
      expect(guard).toContain("a.grantee <> p.proowner and a.privilege_type = 'EXECUTE'");
      expect(guard).toContain("raise exception '0737: unexpected shared STOP carry definition or privileges'");
      expect(guard).not.toMatch(/\b(insert|update|delete|truncate|perform|call|execute\s+format)\b/i);
    }
    expect(after).toContain("revoke all privileges on function public.sms_carry_shared_stops(uuid) from public, anon, authenticated, service_role;");
    expect(sql).not.toMatch(/\bgrant\b/i);
  });
});
