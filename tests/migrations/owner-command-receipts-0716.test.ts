import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const up = readFileSync("supabase/migrations/0716_owner_command_receipts.sql", "utf8");
const down = readFileSync("supabase/rollbacks/0716_owner_command_receipts.down.sql", "utf8");

it("0716 scopes receipts to actor, studio and operation before running the existing command", () => {
  expect(up).toContain("primary key (studio_id, actor_id, operation, request_id)");
  expect(up).toContain("revoke all on schema action_replay_internal from public, anon, authenticated, service_role");
  expect(up).toContain("if v_previous is distinct from v_digest then");
  expect(up).toContain("errcode = 'HN409'");
  expect(up).toContain("public.own_practitioner_in_studio(p_studio_id)");
  expect(up).toContain("public.new_client_waitlist_resolve_owner(p_studio_id, p_actor_user_id)");
  expect(up).toContain("p.id = p_created_by and p.active and p.role = 'owner'");
  for (const [wrapper, command, role] of [
    ["claim_new_client_waitlist_entries_once", "claim_new_client_waitlist_entries", "service_role"],
    ["create_recurring_break_rule_once", "create_recurring_break_rule_and_materialize", "service_role"],
    ["create_studio_tax_once", "create_studio_tax", "authenticated"],
    ["rotate_own_calendar_feed_token_once", "set_own_calendar_feed_token_hash", "authenticated"],
  ]) {
    const body = up.split("create function public." + wrapper + "(")[1].split("$$;")[0];
    const guard = body.indexOf("action_replay_internal.reserve(");
    expect(guard).toBeGreaterThan(0);
    expect(body.indexOf("public." + command + "(")).toBeGreaterThan(guard);
    expect(up).toMatch(new RegExp("grant execute on function public[.]" + wrapper + ".* to " + role + ";"));
    expect(down).toContain("drop function public." + wrapper + "(");
  }
  expect(down).toContain("drop table action_replay_internal.receipts");
});
