import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

// HON-93 / 0427: source contract for the studio SMS pause and the shared-number STOP rule. Behaviour is proved in
// tests/db/studio-sms-pause-0427.db.test.ts.

const ROOT = process.cwd();
const UP = readFileSync(path.join(ROOT, "supabase/migrations/0427_studio_sms_pause_and_shared_sender_stops.sql"), "utf8");
const DOWN = readFileSync(path.join(ROOT, "supabase/rollbacks/0427_studio_sms_pause_and_shared_sender_stops.down.sql"), "utf8");
const code = (sql: string) => sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");

describe("0427 up", () => {
  it("opens its own transaction with a local lock timeout", () => {
    expect(code(UP)).toMatch(/^begin;\nset local lock_timeout = '5s';/m);
    expect(code(UP).trimEnd().endsWith("commit;")).toBe(true);
  });

  it("revokes every function from all four roles by name and grants back to service_role only", () => {
    const fns = [
      "public.set_studio_sms_pause(uuid, boolean, text, text)",
      "public.studio_sms_pause_state(uuid)",
      "public.resolve_approved_studio_sms_sender(uuid)",
      "public.sms_send_permission_facts(uuid, text, timestamptz, jsonb, text[])",
    ];
    for (const fn of fns) {
      for (const role of ["public", "anon", "authenticated", "service_role"]) {
        expect(UP, `${fn} from ${role}`).toContain(`revoke execute on function ${fn} from ${role};`);
      }
      expect(UP).toContain(`grant execute on function ${fn} to service_role;`);
    }
    for (const role of ["public", "anon", "authenticated", "service_role"]) {
      expect(UP).toContain(`revoke execute on function public.studio_sms_paused(uuid) from ${role};`);
    }
    expect(code(UP)).not.toMatch(/grant execute on function public\.studio_sms_paused/);
    expect(code(UP)).not.toMatch(/grant [^;]* on (table )?public\.studio_sms_pause_events/);
    expect(UP).toContain("revoke all on public.studio_sms_pause_events from public, anon, authenticated, service_role;");
  });

  it("the resolver refuses a paused studio", () => {
    const body = UP.slice(UP.indexOf("create or replace function public.resolve_approved_studio_sms_sender("));
    expect(body.slice(0, body.indexOf("$$;"))).toContain("and not public.studio_sms_paused(p_studio_id);");
  });

  it("facts report a sender only when it is some studio's own number", () => {
    expect(UP).toContain("'sender', case when k.studio_sender then k.sender_e164 end,");
    expect(UP).toContain("'stop_stands', k.stop_seq is not null and (not k.studio_sender or k.start_seq is null or k.start_seq < k.stop_seq),");
    expect(UP).toContain("'last_version', c.last_version))");
    expect(UP).toContain("u as (select max(s.occurred_at) as unknown_stop_at from evk s where not s.studio_sender and s.kind = 'stop')");
  });
});

describe("0427 up: Privacy addendum D fixes", () => {
  it("records the session user, not the definer owner", () => {
    expect(code(UP)).not.toMatch(/default current_user/);
    expect((code(UP).match(/db_user\s+text\s+not null default session_user/g) ?? []).length).toBe(2);
  });

  it("carries an in-file privilege self-check over the new table, the platform list and every function", () => {
    const check = UP.slice(UP.indexOf("-- In-file self-check"));
    for (const name of [
      "public.set_studio_sms_pause(uuid, boolean, text, text)",
      "public.studio_sms_pause_state(uuid)",
      "public.register_sms_platform_number(text, text, text)",
      "public.studio_sms_paused(uuid)",
      "public.studio_sms_pause_events",
      "public.sms_platform_numbers",
    ]) {
      expect(check, name).toContain(name);
    }
    expect(check).toContain("raise exception '0427 self-check:");
  });

  it("refuses Hone's own sending identity as a studio sender, on every write of the sender table", () => {
    expect(code(UP)).toMatch(
      /create trigger studio_sms_senders_refuse_platform_number\s+before insert or update of claimed_phone_number, phone_number, messaging_service_sid on public\.studio_sms_senders/,
    );
    for (const role of ["public", "anon", "authenticated", "service_role"]) {
      expect(UP).toContain(`revoke execute on function public.register_sms_platform_number(text, text, text) from ${role};`);
    }
    expect(UP).toContain("revoke all on public.sms_platform_numbers from public, anon, authenticated, service_role;");
  });

  it("a listed platform number is never a studio sender in the facts", () => {
    expect(UP).toContain("and not exists (select 1 from public.sms_platform_numbers x where x.phone_e164 = s.sender_e164) as studio_sender");
  });

  it("the rollback removes the platform list and its refusal", () => {
    expect(DOWN).toContain("drop trigger if exists studio_sms_senders_refuse_platform_number on public.studio_sms_senders;");
    expect(DOWN).toContain("drop table if exists public.sms_platform_numbers;");
  });
});

describe("0427 down", () => {
  it("refuses while a studio is paused, and restores 0423's resolver and 0426's facts", () => {
    expect(DOWN).toContain("0427 down refused: a studio is paused");
    const v0423 = readFileSync(path.join(ROOT, "supabase/migrations/0423_studio_sms_sender_for_send.sql"), "utf8");
    const resolver = (s: string) => {
      const i = s.indexOf("create or replace function public.resolve_approved_studio_sms_sender(");
      return s.slice(i, s.indexOf("$$;", i));
    };
    const facts = (s: string) => {
      const i = s.indexOf("create or replace function public.sms_send_permission_facts(");
      return s.slice(i, s.indexOf("\n$$;", i));
    };
    expect(resolver(DOWN)).toBe(resolver(v0423));
    const v0426 = readFileSync(path.join(ROOT, "supabase/migrations/0426_sms_consent_renewal.sql"), "utf8");
    expect(facts(DOWN)).toBe(facts(v0426));
    expect(DOWN).toContain("drop table if exists public.studio_sms_pause_events;");
  });
});
