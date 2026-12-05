import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// 0420: Front Desk on or off for one studio, with its seat limit. SOURCE contract; the behaviour (only this studio changes, the other-studios
// refusal, the already-open session refused at its next call, the off/accept race) is proved on a real database by
// tests/db/front-desk-studio-control.db.test.ts.

const UP = readFileSync("supabase/migrations/0420_front_desk_studio_control.sql", "utf8");
const DOWN = readFileSync("supabase/rollbacks/0420_front_desk_studio_control.down.sql", "utf8");
const code = (s: string) => s.replace(/--[^\n]*/g, "");
const SIG = "public.admin_set_studio_front_desk(uuid, boolean, integer, uuid, text)";
const FN = code(UP).slice(code(UP).indexOf("create function public.admin_set_studio_front_desk"), code(UP).indexOf("\n$$;", code(UP).indexOf("create function public.admin_set_studio_front_desk")));
const ON = FN.slice(FN.indexOf("if p_on then"), FN.lastIndexOf("if v_listed then"));
const OFF = FN.slice(FN.lastIndexOf("if v_listed then"));

describe("0420 is shaped like a sealed migration", () => {
  it("opens its own transaction and arms lock_timeout inside it, in the up and the down", () => {
    for (const f of [UP, DOWN]) {
      expect(f).toMatch(/^begin;$/m);
      expect(f).toMatch(/^commit;$/m);
      expect(f.indexOf("begin;")).toBeLessThan(f.indexOf("set local lock_timeout"));
    }
  });
  it("writes no row at the top level: every insert or update is inside the new function's body", () => {
    const outside = code(UP).replace(FN, "");
    expect(outside).not.toMatch(/\b(insert into|update public\.|delete from|truncate)\b/i);
  });
  it("refuses to run unless the reused 0362, 0390 and 0405 commands and the front_desk key exist", () => {
    for (const p of [
      "public.admin_grant_front_desk_seats(uuid,integer,text,text,timestamptz,uuid,text,uuid)",
      "public.admin_revoke_front_desk_seats(uuid,text,uuid,text)",
      "public.admin_list_front_desk(uuid)",
      "public.set_platform_rollout_mode(text,text,uuid,text)",
      "public.add_platform_rollout_studio(text,uuid,uuid,text)",
      "public.remove_platform_rollout_studio(text,uuid,uuid,text)",
    ]) expect(UP).toContain(`to_regprocedure('${p}') is null`);
    expect(UP).toMatch(/not exists \(select 1 from public\.platform_rollouts where key = 'front_desk'\)/);
  });
});

describe("grants: every default role revoked by name, then service_role only", () => {
  it("revokes from public, anon, authenticated AND service_role, and grants execute to service_role alone", () => {
    expect(code(UP)).toContain(`revoke all privileges on function ${SIG} from public, anon, authenticated, service_role;`);
    expect(code(UP)).toContain(`grant execute on function ${SIG} to service_role;`);
    expect(code(UP).match(/grant execute on function/g)).toHaveLength(1);
  });
  it("self-checks that anon and authenticated cannot execute and service_role can", () => {
    expect(UP).toMatch(/has_function_privilege\('anon', f, 'execute'\) or has_function_privilege\('authenticated', f, 'execute'\)/);
    expect(UP).toMatch(/if not has_function_privilege\('service_role', f, 'execute'\)/);
  });
  it("is a security definer with a pinned search path", () => {
    expect(FN).toMatch(/security definer\s+set search_path = pg_catalog, pg_temp/);
  });
});

describe("lock order and what each branch may touch", () => {
  it("locks the front_desk rollout row FOR UPDATE before anything else is read or written", () => {
    const lock = FN.indexOf("where r.key = 'front_desk' for update");
    expect(lock).toBeGreaterThan(-1);
    expect(lock).toBeLessThan(FN.indexOf("from public.studios s where s.id = p_studio_id"));
    expect(lock).toBeLessThan(FN.indexOf("pg_advisory_xact_lock"));
  });
  it("ON takes the studio seat lock after the rollout row, and reads the current limit only under it", () => {
    const seat = ON.indexOf("pg_advisory_xact_lock(hashtextextended('hone:front-desk-seats:' || p_studio_id::text, 0))");
    expect(seat).toBeGreaterThan(-1);
    expect(ON.indexOf("v_limit_before := public.front_desk_seat_limit(p_studio_id)")).toBeGreaterThan(seat);
  });
  it("ON refuses while the key is off and another studio is listed, BEFORE any write", () => {
    const refuse = ON.indexOf("'other_studios_listed'");
    expect(refuse).toBeGreaterThan(-1);
    for (const w of ["set_platform_rollout_mode(", "add_platform_rollout_studio(", "admin_grant_front_desk_seats(", "admin_revoke_front_desk_seats(", "insert into"]) {
      expect(ON.indexOf(w), w).toBeGreaterThan(refuse);
    }
  });
  it("OFF claims, grants or revokes no seat and touches no receptionist row", () => {
    expect(OFF).toContain("remove_platform_rollout_studio('front_desk', p_studio_id");
    for (const banned of ["front_desk_seat_claim", "admin_grant_front_desk_seats", "admin_revoke_front_desk_seats", "studio_receptionists set", "update public.studio_receptionists"]) {
      expect(OFF, banned).not.toContain(banned);
    }
  });
  // Codex P2 on 0420: an invitation that passed the 0390 guard (which holds the seat lock until it commits) before the listing was removed must
  // not stay pending. OFF cancels, waits for the SAME seat lock, and cancels again; the first cancel runs before the lock so an in-flight accept
  // (invitation row, then seat lock) cannot deadlock with it. Behaviour: the two-connection tests in tests/db/front-desk-studio-control.db.test.ts.
  it("OFF cancels, then takes the studio's seat lock, then cancels again: the lock sits between the two cancels and is the only lock it takes", () => {
    const CANCEL = /update public\.pending_invitations pi\s+set status = 'revoked'\s+where pi\.studio_id = p_studio_id and pi\.role = 'receptionist' and pi\.status = 'pending';/g;
    const cancels = [...OFF.matchAll(CANCEL)].map((m) => m.index ?? -1);
    expect(cancels).toHaveLength(2);
    const seat = OFF.indexOf("pg_advisory_xact_lock(hashtextextended('hone:front-desk-seats:' || p_studio_id::text, 0))");
    expect(seat).toBeGreaterThan(cancels[0]);
    expect(seat).toBeLessThan(cancels[1]);
    expect(OFF.match(/pg_advisory_xact_lock/g)).toHaveLength(1);
    expect(OFF.indexOf("remove_platform_rollout_studio(")).toBeLessThan(cancels[0]);
    expect(OFF).toMatch(/v_revoked := v_revoked \+ v_late;/);
  });
  it("OFF cancels only this studio's PENDING RECEPTIONIST invitations", () => {
    expect(OFF).toMatch(/update public\.pending_invitations pi\s+set status = 'revoked'\s+where pi\.studio_id = p_studio_id and pi\.role = 'receptionist' and pi\.status = 'pending';/);
    expect(OFF).not.toMatch(/update public\.pending_invitations[^;]*role = 'practitioner'/);
  });
});

describe("audit: one summary row per real change, ids and numbers only", () => {
  it("writes target_type front_desk with the three named actions, and never a name, email or reason in metadata", () => {
    const inserts = FN.match(/insert into public\.admin_action_events[\s\S]*?\);/g) ?? [];
    expect(inserts).toHaveLength(2);
    for (const i of inserts) {
      expect(i).toContain("'front_desk', p_studio_id::text");
      const meta = i.slice(i.indexOf("jsonb_build_object("));
      expect(meta).not.toMatch(/email|name|reason/i);
    }
    for (const a of ["front_desk_studio_enabled", "front_desk_studio_seat_limit_set", "front_desk_studio_disabled"]) expect(FN).toContain(`'${a}'`);
  });
  it("answers with a closed set of statuses", () => {
    const statuses = [...FN.matchAll(/'status', (?:case when v_was_on then '(\w+)' else '(\w+)' end|'(\w+)')/g)].flatMap((m) => m.slice(1).filter(Boolean)).sort();
    expect([...new Set(statuses)]).toEqual(["disabled", "enabled", "not_found", "other_studios_listed", "seat_limit_set", "unchanged"]);
  });
});

describe("the down", () => {
  it("drops only the new function, refusing when it is absent", () => {
    expect(DOWN).toContain("drop function public.admin_set_studio_front_desk(uuid, boolean, integer, uuid, text);");
    expect(DOWN).toMatch(/is null then\s+raise exception '0420 down: admin_set_studio_front_desk is not present; refusing' using errcode = '55000'/);
    expect(code(DOWN)).not.toMatch(/\b(insert into|update public\.|delete from)\b/i);
  });
});
