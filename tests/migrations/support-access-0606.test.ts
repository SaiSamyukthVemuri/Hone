import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { normalizeSql } from "./helpers/grant-posture";
import { fileForVersion, isRepoMax } from "./helpers/migration-state";

// 0606: source contract. Behaviour is proved in tests/db/support-access-0606.db.test.ts.
const read = (path: string) => normalizeSql(stripComments(readFileSync(path, "utf8")));
const UP = read(`supabase/migrations/${fileForVersion("0606")}`);
const DOWN = read("supabase/rollbacks/0606_support_access.down.sql");
const n = (sql: string) => normalizeSql(sql);
const SERVER = ["request_support_access(uuid, text, text[], integer, uuid, text)", "stop_support_access(uuid, uuid, uuid, text)", "open_support_part(uuid, uuid, text, uuid, text)", "hone_support_history(uuid, timestamptz)"];
const OWNER = ["answer_support_request(uuid, uuid, boolean)", "stop_my_support_access(uuid, uuid)", "my_support_sessions(uuid, timestamptz)", "my_support_notice(uuid)"];

describe("0606 support access", () => {
  it("is the newest migration", () => expect(isRepoMax("0606")).toBe(true));

  it("both files run in their own transaction with a lock timeout", () => {
    for (const sql of [UP, DOWN]) {
      expect(sql.trimStart().startsWith(n("begin; set local lock_timeout = '5s';"))).toBe(true);
      expect(sql.trimEnd().endsWith(n("commit;"))).toBe(true);
    }
  });

  it("gives the operator's commands to the server and the owner's to signed-in people, and nobody a table", () => {
    for (const f of SERVER) expect(UP).toContain(n(`grant execute on function public.${f} to service_role;`));
    for (const f of OWNER) expect(UP).toContain(n(`grant execute on function public.${f} to authenticated;`));
    expect(UP.match(/grant execute/g)).toHaveLength(SERVER.length + OWNER.length);
    expect(UP).not.toMatch(/grant (select|insert|update|delete|all)/);
    for (const f of [...SERVER, ...OWNER]) expect(DOWN).toContain(n(`drop function public.${f};`));
  });

  it("nothing empties the two tables, and the rollback locks them before it looks", () => {
    for (const t of ["sessions", "views"]) expect(UP).toContain(n(`before truncate on public.hone_support_${t} for each statement execute function public.hone_support_${t}_guard();`));
    const lock = DOWN.indexOf(n("lock table public.hone_support_sessions, public.hone_support_views in access exclusive mode;"));
    expect(lock).toBeGreaterThan(0);
    expect(lock).toBeLessThan(DOWN.indexOf("if exists"));
  });

  it("nobody answers a request that they made, and each answer reaches the audit list", () => {
    const body = (from: string, to: string) => UP.slice(UP.indexOf("create function public." + from), UP.indexOf("create function public." + to));
    expect(body("answer_support_request", "stop_my_support_access")).toMatch(/s\.operator_id = auth\.uid\(\)/);
    for (const [from, to] of [["answer_support_request", "stop_my_support_access"], ["stop_my_support_access", "open_support_part"]]) expect(body(from, to)).toContain("public.hone_support_owner_audit(");
  });

  it("writes only its own two tables and the audit list", () => {
    const written = [...UP.matchAll(/\b(?:insert into|update|delete from) public\.(\w+)/g)].map((m) => m[1]);
    expect(new Set(written)).toEqual(new Set(["hone_support_sessions", "hone_support_views", "admin_action_events"]));
    expect(UP).not.toMatch(/\bor replace\b|alter table public\.(?!%i)/i);
  });

  it("the parts read no client, note, chart, form or recipient", () => {
    const open = UP.slice(UP.indexOf("create function public.open_support_part"), UP.indexOf("create function public.hone_support_history"));
    expect(open.length).toBeGreaterThan(500);
    expect(open).not.toMatch(/public\.(clients?|sessions|session_\w+|client_\w+|consent\w*|intake\w*)\b|client_id|appointment_id|\bnotes?\b|recipient|provider_/);
    expect(UP).toContain(n("parts <@ array['schedule', 'settings', 'messages']"));
  });
});
