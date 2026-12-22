import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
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
  it("owner decision, 11 Dec: does not redefine the facts, so 0426's per-number STOP and START (by sequence, per sender) stand", () => {
    expect(code(UP)).not.toContain("function public.sms_send_permission_facts(");
    const v0426 = readFileSync(path.join(ROOT, "supabase/migrations/0426_sms_consent_renewal.sql"), "utf8");
    expect(v0426).toContain("'stop_stands', k.stop_seq is not null and (k.start_seq is null or k.start_seq < k.stop_seq),");
    expect(v0426).toContain("u as (select max(s.occurred_at) as unknown_stop_at from ev s where s.sender_e164 is null and s.kind = 'stop')");
  });
});
describe("0427 up: session user, privilege self-check and platform numbers", () => {
  it("records the session user, not the definer owner", () => {
    expect(code(UP)).not.toMatch(/default current_user/);
    expect((code(UP).match(/db_user\s+text\s+not null default session_user/g) ?? []).length).toBe(3);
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
      "public.attribute_legacy_sms_stops(text, text)",
      "public.sms_legacy_stop_sender()",
      "public.sms_legacy_stop_attribution",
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
  it("owner decision, 11 Dec 2026 (decision 2b): the legacy-STOP attribution is service_role only, and its record is closed and append-only", () => {
    for (const fn of ["public.attribute_legacy_sms_stops(text, text)", "public.sms_legacy_stop_sender()"]) {
      for (const role of ["public", "anon", "authenticated", "service_role"]) expect(UP).toContain(`revoke execute on function ${fn} from ${role};`);
      expect(UP).toContain(`grant execute on function ${fn} to service_role;`);
    }
    expect(UP).toContain("revoke all on public.sms_legacy_stop_attribution from public, anon, authenticated, service_role;");
    expect(UP).toMatch(/create trigger sms_legacy_stop_attribution_row_guard before update or delete on public\.sms_legacy_stop_attribution/);
    expect(DOWN).toContain("drop function if exists public.attribute_legacy_sms_stops(text, text);");
    expect(DOWN).toContain("drop table if exists public.sms_legacy_stop_attribution;");
  });
  it("the rollback removes the platform list and its refusal", () => {
    expect(DOWN).toContain("drop trigger if exists studio_sms_senders_refuse_platform_number on public.studio_sms_senders;");
    expect(DOWN).toContain("drop table if exists public.sms_platform_numbers;");
  });
});
describe("0427 down", () => {
  it("refuses while a studio is paused, restores 0423's resolver, and leaves 0426's facts alone (0427 never changed them)", () => {
    expect(DOWN).toContain("0427 down refused: a studio is paused");
    const v0423 = readFileSync(path.join(ROOT, "supabase/migrations/0423_studio_sms_sender_for_send.sql"), "utf8");
    const resolver = (s: string) => {
      const i = s.indexOf("create or replace function public.resolve_approved_studio_sms_sender(");
      return s.slice(i, s.indexOf("$$;", i));
    };
    expect(resolver(DOWN)).toBe(resolver(v0423));
    expect(code(DOWN)).not.toContain("sms_send_permission_facts");
    expect(DOWN).toContain("drop table if exists public.studio_sms_pause_events;");
  });
});
describe("register_sms_platform_number appends each missing identity", () => {
  const fn = () => {
    const at = UP.indexOf("create or replace function public.register_sms_platform_number(");
    return UP.slice(at, UP.indexOf("$$;", at));
  };
  it("returns which identities it added, as jsonb", () => {
    expect(fn()).toMatch(/\) returns jsonb/);
    expect(fn()).toContain("'added', to_jsonb(v_added)");
  });
  it("never answers already_registered when only ONE of the two is listed (no OR test across both)", () => {
    expect(fn()).not.toMatch(/x\.phone_e164 = p_phone_e164 or x\.messaging_service_sid = p_messaging_service_sid/);
    expect(fn()).toMatch(/v_phone_new\s*:=\s*p_phone_e164 is not null and not exists/);
    expect(fn()).toMatch(/v_service_new\s*:=\s*p_messaging_service_sid is not null and not exists/);
    expect(fn()).toMatch(/if not v_phone_new and not v_service_new then/);
  });
  it("appends each added identity as a typed element, never text[] || an untyped literal", () => {
    expect(fn()).not.toMatch(/v_added\s*\|\|/);
    expect(fn()).toContain("v_added := array_append(v_added, 'phone'::text);");
    expect(fn()).toContain("v_added := array_append(v_added, 'messaging_service'::text);");
  });
  it("checks studio ownership of every supplied identity BEFORE the repeat (already_registered) answer", () => {
    const f = fn();
    const held = f.indexOf("v_held :=");
    const repeat = f.indexOf("if not v_phone_new and not v_service_new then");
    expect(held).toBeGreaterThan(-1);
    expect(held).toBeLessThan(repeat);
    const heldExpr = f.slice(held, f.indexOf(";", held));
    expect(heldExpr).toMatch(/p_phone_e164 is not null and \(ss\.phone_number = p_phone_e164 or ss\.claimed_phone_number = p_phone_e164\)/);
    expect(heldExpr).toMatch(/v_mg is not null and lower\(ss\.messaging_service_sid\) = lower\(v_mg\)/);
    expect(heldExpr).toContain("ss.status <> 'released'");
    expect(heldExpr).not.toMatch(/v_phone_new|v_service_new/);
    const repeatBranch = f.slice(repeat, f.indexOf("end if;", repeat));
    expect(repeatBranch).toContain("case when v_held then 'registered_held_by_studio' else 'already_registered' end");
  });
  it("the launch gate fails on registered_held_by_studio (script exit code and runbook)", () => {
    const script = readFileSync(path.join(ROOT, "scripts/sms-platform-number.mjs"), "utf8");
    expect(script).toContain('return ["registered", "already_registered", "attributed", "already_attributed"].includes(result) ? 0 : 1;');
    const runbook = readFileSync(path.join(ROOT, "docs/runbooks/sms-p0-activation.md"), "utf8");
    expect(runbook).toMatch(/Anything else, including `registered_held_by_studio`, stops here/);
    expect(runbook).toMatch(/on a repeat the command also returns\s+`registered_held_by_studio` while a studio still holds/);
  });
  it("serialises registrations so two concurrent calls cannot both add the same identity", () => {
    expect(fn()).toContain("lock table public.sms_platform_numbers in share row exclusive mode;");
  });
  it("waits for studio sender writers before checking which studio holds an identity", () => {
    const f = fn();
    const writers = f.indexOf("lock table public.studio_sms_senders in share mode;");
    expect(writers).toBeGreaterThan(-1);
    expect(writers).toBeLessThan(f.indexOf("lock table public.sms_platform_numbers"));
    expect(writers).toBeLessThan(f.indexOf("v_held :="));
  });
  it("keeps the same input refusals", () => {
    expect(fn()).toContain("p_phone_e164 !~ '^\\+[1-9][0-9]{7,14}$'");
    expect(fn()).toContain("p_messaging_service_sid !~ '^MG[0-9a-fA-F]{32}$'");
  });
});
describe("Messaging Service ids are compared case-blind", () => {
  const fn = () => {
    const at = UP.indexOf("create or replace function public.register_sms_platform_number(");
    return UP.slice(at, UP.indexOf("$$;", at));
  };
  const trig = () => {
    const at = UP.indexOf("create or replace function public.studio_sms_senders_refuse_platform_number(");
    return UP.slice(at, UP.indexOf("$$;", at));
  };
  it("the list column accepts only the canonical lowercase spelling", () => {
    expect(UP).toContain("messaging_service_sid text        unique check (messaging_service_sid is null or messaging_service_sid ~ '^MG[0-9a-f]{32}$')");
  });
  it("the writer stores MG + lowercase hex and checks for an existing entry by that spelling", () => {
    expect(fn()).toContain("v_mg := case when p_messaging_service_sid is null then null else 'MG' || lower(substr(p_messaging_service_sid, 3)) end;");
    expect(fn()).toContain("where x.messaging_service_sid = v_mg");
    expect(fn()).toContain("case when v_service_new then v_mg end");
    expect(fn()).toContain("lower(ss.messaging_service_sid) = lower(v_mg)");
  });
  it("the studio-sender refusal compares lower() on both sides", () => {
    expect(trig()).toContain("lower(x.messaging_service_sid) = lower(new.messaging_service_sid)");
    expect(trig()).not.toMatch(/x\.messaging_service_sid = new\.messaging_service_sid/);
  });
});

describe("0427 carries shared STOP history even when an appointment send had no delivery ledger row", () => {
  it("uses the appointment claim in addition to the provider message ID", () => {
    const at = UP.indexOf("create or replace function public.sms_carry_shared_stops(p_sender_id uuid)");
    const carry = UP.slice(at, UP.indexOf("$$;", at));
    expect(carry).toContain("m.provider_message_sid is not null");
    expect(carry).toContain("from public.appointments a where a.studio_id = v_studio");
    for (const smsType of ["confirmation", "reminder_24h", "reminder_2h"]) {
      expect(carry).toContain(`a.sms_${smsType}_send_attempts`);
    }
  });
});
