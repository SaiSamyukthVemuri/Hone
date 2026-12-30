import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { readClosedPeople } from "@/lib/admin/business/closed-people";

type Row = Record<string, unknown>;
function client(tables: Record<string, Row[] | null>, signIns: Record<string, string | null>) {
  const asked: string[] = [];
  const from = (table: string) => {
    let ids: unknown[] | null = null;
    const filters: string[] = [];
    const q: Row = {};
    for (const name of ["select", "order", "range"]) q[name] = () => q;
    q.is = (column: string, value: unknown) => (filters.push(column + " is " + value), q);
    q.eq = (column: string, value: unknown) => (filters.push(column + " = " + value), q);
    q.in = (_: string, values: unknown[]) => ((ids = values), q);
    q.then = (done: (answer: Row) => unknown) => {
      asked.push([table, ...filters].join(" "));
      const rows = tables[table];
      return Promise.resolve(rows ? { data: rows.filter((row) => !ids || ids.includes(row.id)), error: null } : { data: null, error: { code: "42501", message: "private account details" } }).then(done);
    };
    return q;
  };
  const getUserById = vi.fn(async (id: string) => (id in signIns ? { data: { user: { last_sign_in_at: signIns[id] } }, error: null } : { data: null, error: { message: "no" } }));
  return { asked, admin: { from, auth: { admin: { getUserById } } } as unknown as SupabaseClient };
}
const place = (id: string, role?: string) => ({ id, studio_id: "shut", user_id: "u-" + id, created_at: "2026-01-01T00:00:00Z", ...(role ? { role } : {}) });
const members = [{ member_id: "a", member_kind: "practitioner" }, { member_id: "b", member_kind: "practitioner" }, { member_id: "c", member_kind: "receptionist" }];

describe("the people of a suspended studio", () => {
  it("are those the suspension switched off, with their role and their real last day", async () => {
    const { admin, asked } = client({ hone_studio_closure_members: members, practitioners: [place("a", "owner"), place("b", "practitioner"), place("left", "practitioner")], studio_receptionists: [place("c")] }, { "u-a": "2026-12-20T10:00:00Z", "u-b": null });
    const { data } = await readClosedPeople(admin);
    expect(data!.map((r) => [r.id, r.role, r.last_used_at, r.last_used_unread])).toEqual([["a", "owner", "2026-12-20T10:00:00Z", false], ["b", "practitioner", null, false], ["c", "receptionist", null, true]]);
    expect(asked).toEqual(["hone_studio_closure_members hone_studio_closures.ended_at is null", "practitioners active = false", "studio_receptionists active = false"]);
  });
  it.each(["hone_studio_closure_members", "practitioners", "studio_receptionists"])("a failed read of %s is a gap, never fewer people", async (table) => {
    const { admin } = client({ hone_studio_closure_members: members, practitioners: [], studio_receptionists: [], [table]: null }, {});
    const result = await readClosedPeople(admin);
    expect(result.data).toBeNull();
    expect(result.error).toEqual({ code: "42501", message: "Could not read the studio team." });
  });
});
