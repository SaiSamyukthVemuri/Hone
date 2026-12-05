import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildCensus, stripComments } from "./helpers/function-census";
import { BLANKET_FUNCTION_GRANT, REQUIRED_REVOKES, grantedRoles, normalizeSql, revokedRoles } from "./helpers/grant-posture";
import { countVersion, fileForVersion } from "./helpers/migration-state";

// 0415 (HON-48 / HON-44): practitioner handover, Ready for checkout, and completion by the assigned
// practitioner. Source contract; behaviour is proved in tests/db/practitioner-handover.db.test.ts.
// NO isRepoMax pin: 0409-0414 are reserved by open PRs, so a pin here goes red in composition.
const UP = readFileSync(`supabase/migrations/${fileForVersion("0415")}`, "utf8");
const DOWN = readFileSync("supabase/rollbacks/0415_practitioner_handover_and_ready_for_checkout.down.sql", "utf8");
const UP_CODE = stripComments(UP);

function liveBody(name: string): string {
  const dir = "supabase/migrations";
  const census = buildCensus(readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()
    .map((n) => ({ name: n, sql: readFileSync(`${dir}/${n}`, "utf8") })));
  const live = [...census.functions.values()].filter((d) => d.schema === "public" && d.name === name);
  expect(live).toHaveLength(1);
  return normalizeSql(live[0].body);
}

describe("0415 practitioner handover and Ready for checkout", () => {
  it("is one file that opens its own transaction and arms lock_timeout inside it, up and down", () => {
    expect(countVersion("0415")).toBe(1);
    for (const f of [UP, DOWN]) {
      expect(f).toMatch(/^begin;$/m);
      expect(f).toMatch(/^commit;$/m);
      expect(f.indexOf("begin;")).toBeLessThan(f.indexOf("set local lock_timeout"));
    }
  });

  it("the two new commands revoke from all four roles by name and grant to authenticated only", () => {
    for (const [fn, args] of [
      ["hand_over_appointment", "uuid, uuid, uuid, uuid, uuid"],
      ["mark_appointment_ready_for_checkout", "uuid, uuid"],
    ]) {
      expect(revokedRoles(UP_CODE, fn, args)).toEqual(REQUIRED_REVOKES);
      expect(grantedRoles(UP_CODE, fn, args)).toEqual(["authenticated"]);
    }
    expect(UP_CODE).not.toMatch(BLANKET_FUNCTION_GRANT);
  });

  it("mark_appointment_complete stays service_role only, up and down", () => {
    for (const f of [UP_CODE, stripComments(DOWN)]) {
      expect(revokedRoles(f, "mark_appointment_complete", "uuid, uuid, uuid")).toEqual(["anon", "authenticated", "public"]);
      expect(grantedRoles(f, "mark_appointment_complete", "uuid, uuid, uuid")).toEqual(["service_role"]);
    }
  });

  it("no role can write either new table; reads are owner (log) and member (ready) under RLS", () => {
    const c = normalizeSql(UP_CODE);
    expect(c).toContain("revoke all on public.appointment_handovers from public,anon,authenticated,service_role;");
    expect(c).toContain("revoke all on public.appointment_checkout_ready from public,anon,authenticated,service_role;");
    expect(c.match(/grant [^;]* on public\.appointment_(handovers|checkout_ready)[^;]*;/g)).toEqual([
      "grant select on public.appointment_handovers to authenticated;",
      "grant select on public.appointment_checkout_ready to authenticated;",
    ]);
    expect(c).toContain("using(public.is_studio_owner(appointment_handovers.studio_id))");
    expect(c).toContain("using(public.is_studio_member(appointment_checkout_ready.studio_id))");
  });

  it("the handover resolves its actor from auth.uid(), never from a parameter, and writes log, audit and notification in one function", () => {
    const body = liveBody("hand_over_appointment");
    expect(body).toContain("v_uid uuid := auth.uid()");
    expect(body).toContain("where pr.user_id = v_uid and pr.studio_id = p_studio_id and pr.active = true");
    const update = body.indexOf("update public.appointments");
    const log = body.indexOf("insert into public.appointment_handovers");
    const audit = body.indexOf("insert into public.appointment_audit");
    const note = body.indexOf("insert into public.practitioner_notifications");
    expect(update).toBeGreaterThan(0);
    expect(update).toBeLessThan(log);
    expect(log).toBeLessThan(audit);
    expect(audit).toBeLessThan(note);
    // Every refusal returns before the first write.
    expect(body.lastIndexOf("return query select 'stale_appointment'")).toBeLessThan(update);
    // The notification never carries an email: names are display names with a neutral fallback.
    expect(body).not.toMatch(/\bemail\b/);
  });

  it("completion: owner any, otherwise only the assignee; an unassigned appointment is owner-only (pinned)", () => {
    const body = liveBody("mark_appointment_complete");
    expect(body).toContain("if v_role <> 'owner' and(v_assigned is null or v_assigned <> p_practitioner_id)then");
  });

  it("the down file drops what 0415 added and restores the 0175 completion body", () => {
    const original = readFileSync("supabase/migrations/0175_appointment_transition_integrity.sql", "utf8");
    const strip = (s: string) => normalizeSql(stripComments(s));
    const i = original.indexOf("create or replace function public.mark_appointment_complete(");
    const block = strip(original.slice(i, original.indexOf("\n$$;\n", i) + "\n$$;\n".length));
    expect(block.length).toBeGreaterThan(500);
    expect(strip(DOWN)).toContain(block);
    const c = stripComments(DOWN);
    expect(c).toMatch(/drop function if exists public\.hand_over_appointment\(uuid, uuid, uuid, uuid, uuid\);/);
    expect(c).toMatch(/drop function if exists public\.mark_appointment_ready_for_checkout\(uuid, uuid\);/);
    expect(c).toMatch(/drop table if exists public\.appointment_handovers;/);
    expect(c).toMatch(/drop table if exists public\.appointment_checkout_ready;/);
    expect(c).toMatch(/drop trigger if exists appointment_checkout_ready_clear_on_reopen_trg on public\.appointments;/);
  });

  it("a reversed completion clears the Ready mark in the same transaction (trigger on the one transition, no grants)", () => {
    const c = normalizeSql(UP_CODE);
    expect(c).toContain(
      "after update of status on public.appointments for each row when(old.status = 'completed' and new.status is distinct from 'completed')",
    );
    expect(liveBody("appointment_checkout_ready_clear_on_reopen")).toContain(
      "delete from public.appointment_checkout_ready r where r.appointment_id = new.id and r.studio_id = new.studio_id;",
    );
    expect(revokedRoles(UP_CODE, "appointment_checkout_ready_clear_on_reopen", "")).toEqual(REQUIRED_REVOKES);
    expect(grantedRoles(UP_CODE, "appointment_checkout_ready_clear_on_reopen", "")).toEqual([]);
  });
});
