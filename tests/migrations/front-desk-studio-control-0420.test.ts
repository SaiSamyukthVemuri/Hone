import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// 0420: Front Desk on or off for one studio, with its seat limit. SOURCE contract; the behaviour (only this studio changes, the other-studios
// refusal, the already-open session refused at its next call, the off/accept race) is proved on a real database by
// tests/db/front-desk-studio-control.db.test.ts, which also runs the down and the up again inside one rolled-back transaction.

const UP = readFileSync("supabase/migrations/0420_front_desk_studio_control.sql", "utf8");
const DOWN = readFileSync("supabase/rollbacks/0420_front_desk_studio_control.down.sql", "utf8");
const code = (s: string) => s.replace(/--[^\n]*/g, "");
const SIG = "public.admin_set_studio_front_desk(uuid, boolean, integer, uuid, text)";
const FN = code(UP).slice(code(UP).indexOf("create function public.admin_set_studio_front_desk"), code(UP).indexOf("\n$$;", code(UP).indexOf("create function public.admin_set_studio_front_desk")));
const ON = FN.slice(FN.indexOf("if p_on then"), FN.lastIndexOf("if v_listed then"));
const OFF = FN.slice(FN.lastIndexOf("if v_listed then"));
const SEAT_LOCK = "pg_advisory_xact_lock(hashtextextended('hone:front-desk-seats:'";
// The receptionist-invitation guard: 0390's body, 0420's replacement, and the copy the down restores. prosrc() is the text between the dollar
// quotes, which is what pg_proc.prosrc holds and what the md5 self-checks hash.
const guardFile = (f: string) => {
  const at = f.search(/create (?:or replace )?function public\.pending_invitations_front_desk_guard\(\)/);
  if (at < 0) throw new Error("pending_invitations_front_desk_guard not found");
  return f.slice(at, f.indexOf("\n$$;", at) + 4);
};
const prosrc = (fn: string) => fn.slice(fn.indexOf("as $$") + 5, fn.lastIndexOf("$$;"));
const md5 = (t: string) => createHash("md5").update(t, "utf8").digest("hex");
const GUARD_0390 = guardFile(readFileSync("supabase/migrations/0390_front_desk_rollout_and_seats.sql", "utf8"));
const GUARD_0420 = guardFile(UP);
const GUARD_DOWN = guardFile(DOWN);
const MD5_0390 = "aeb1bd787b424712cbde73f83c87cff4";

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
  // The 0420 lock order (the architecture review after two Codex P2s). Behaviour: the multi-connection tests in
  // tests/db/front-desk-studio-control.db.test.ts ("0420 lock order: ...").
  it("OFF never takes the seat lock and cancels exactly once, after the listing is removed", () => {
    expect(OFF).not.toContain("pg_advisory_xact_lock");
    expect(OFF).not.toContain("front-desk-seats");
    const CANCEL = /update public\.pending_invitations pi\s+set status = 'revoked'\s+where pi\.studio_id = p_studio_id and pi\.role = 'receptionist' and pi\.status = 'pending';/g;
    const cancels = [...OFF.matchAll(CANCEL)].map((m) => m.index ?? -1);
    expect(cancels).toHaveLength(1);
    expect(OFF.indexOf("remove_platform_rollout_studio(")).toBeLessThan(cancels[0]);
    expect(FN).not.toContain("v_late");
  });
  it("the seat lock appears once in the whole command, in ON only", () => {
    expect(FN.split(SEAT_LOCK)).toHaveLength(2);
    expect(ON).toContain(SEAT_LOCK);
  });
  it("the header states the three-path lock order and why the seat lock is still last", () => {
    const header = UP.slice(UP.indexOf("-- LOCK ORDER"), UP.indexOf("-- STARTS AS IT IS."));
    for (const path of ["1. SWITCH-OFF", "2. INVITER", "3. ACCEPT"]) expect(header, path).toContain(path);
    expect(header).toContain("It NEVER takes the seat lock.");
    expect(header).toContain("The seat lock is still LAST on every path that takes it (0390's rule)");
    expect(header).toContain("set_platform_rollout_mode 'front_desk' -> 'off'");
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

describe("the receptionist-invitation guard: 0390's body plus the two FOR SHARE reads", () => {
  it("refuses to run unless the guard is exactly 0390's body, by md5, and the 0390 trigger points at it", () => {
    expect(md5(prosrc(GUARD_0390))).toBe(MD5_0390);
    const pre = UP.slice(UP.indexOf("do $$"), UP.indexOf("create function public.admin_set_studio_front_desk"));
    expect(pre).toContain(`is distinct from '${MD5_0390}' then`);
    expect(pre).toContain("raise exception '0420: pending_invitations_front_desk_guard is not the 0390 body'");
    expect(pre).toContain("t.tgname = 'pending_invitations_front_desk_guard_trg'");
  });
  it("differs from 0390 ONLY by the two FOR SHARE reads and their comment", () => {
    const before = prosrc(GUARD_0390).split("\n");
    const added = prosrc(GUARD_0420).split("\n").filter((l) => !before.includes(l));
    expect(added.filter((l) => !l.trim().startsWith("--")).map((l) => l.trim())).toEqual([
      "perform 1 from public.platform_rollouts r where r.key = 'front_desk' for share;",
      "perform 1 from public.platform_rollout_studios s where s.rollout_key = 'front_desk' and s.studio_id = new.studio_id for share;",
    ]);
    expect(prosrc(GUARD_0420).split("\n").filter((l) => !added.includes(l)).join("\n")).toBe(prosrc(GUARD_0390));
    const signature = (g: string) => g.slice(0, g.indexOf("as $$")).replace("create or replace function", "create function");
    expect(signature(GUARD_0420)).toBe(signature(GUARD_0390));
  });
  it("takes the rollout row, then the listing row, inside the entering-pending branch and before the claim", () => {
    const body = code(prosrc(GUARD_0420));
    const branch = body.indexOf("if new.role = 'receptionist' and new.status = 'pending'");
    const rollout = body.indexOf("from public.platform_rollouts r where r.key = 'front_desk' for share");
    const listing = body.indexOf("from public.platform_rollout_studios s where s.rollout_key = 'front_desk' and s.studio_id = new.studio_id for share");
    const claim = body.indexOf("public.front_desk_seat_claim(new.studio_id, null, new.id)");
    expect(branch).toBeGreaterThan(-1);
    expect(rollout).toBeGreaterThan(branch);
    expect(listing).toBeGreaterThan(rollout);
    expect(claim).toBeGreaterThan(listing);
    // Inside the branch: no `end if;` closes it between the branch test and the two reads.
    expect(body.slice(branch, listing)).not.toContain("end if;");
  });
  it("revokes the guard from all four roles by name and self-checks that none can execute it", () => {
    expect(code(UP)).toContain("revoke all privileges on function public.pending_invitations_front_desk_guard() from public, anon, authenticated, service_role;");
    expect(UP).toContain("has_function_privilege('service_role', g, 'execute')");
    expect(UP).toContain("raise exception '0420 self-check: pending_invitations_front_desk_guard was not replaced'");
  });
});

describe("the down", () => {
  it("drops the new function and restores the 0390 guard byte for byte, refusing unless both are 0420's", () => {
    expect(DOWN).toContain("drop function public.admin_set_studio_front_desk(uuid, boolean, integer, uuid, text);");
    expect(DOWN).toMatch(/is null then\s+raise exception '0420 down: admin_set_studio_front_desk is not present; refusing' using errcode = '55000'/);
    expect(GUARD_DOWN).toBe(GUARD_0390.replace("create function", "create or replace function"));
    expect(md5(prosrc(GUARD_DOWN))).toBe(MD5_0390);
    expect(DOWN).toContain(`is distinct from '${md5(prosrc(GUARD_0420))}' then\n    raise exception '0420 down: pending_invitations_front_desk_guard is not the 0420 body; refusing'`);
    expect(DOWN).toContain(`is distinct from '${MD5_0390}' then\n    raise exception '0420 down self-check`);
    expect(code(DOWN)).toContain("revoke all privileges on function public.pending_invitations_front_desk_guard() from public, anon, authenticated, service_role;");
    expect(code(DOWN)).not.toMatch(/\b(insert into|update public\.|delete from)\b/i);
  });
});
