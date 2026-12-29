import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { STUDIO_ACTIVITY_WINDOW_MS, loadStudioActivity } from "@/lib/admin/studio-activity";
import { STAFF_SIGN_IN_CAP, loadStaffSignIns, signInState } from "@/lib/admin/staff-sign-in";
const NOW = Date.parse("2026-11-27T12:00:00Z");
const hoursAgo = (h: number) => new Date(NOW - h * 3_600_000).toISOString();
function activityClient(at: string | null, broken: "error" | "throw" | "missing" | null = null) {
  const calls: unknown[] = [];
  return {
    calls,
    client: {
      rpc(name: string, args: unknown) {
        calls.push([name, args]);
        const page = { order: () => page, range: async () => {
          if (broken === "throw") throw new Error("boom");
          if (broken === "error") return { data: null, error: { code: "PGRST202", message: "x" } };
          return { data: broken === "missing" ? [] : [{ studio_id: "studio-1", last_activity_at: at, new_work_stops_at: null }], error: null };
        } };
        return page;
      },
    } as never,
  };
}
const activity = (at: string | null, broken?: "error" | "throw" | "missing") => loadStudioActivity(activityClient(at, broken).client, "studio-1", NOW);
describe("loadStudioActivity", () => {
  it("asks for one studio, and the window is exactly 24 hours", async () => {
    const { client, calls } = activityClient(hoursAgo(5));
    expect(await loadStudioActivity(client, "studio-1", NOW)).toEqual({ state: "active", at: hoursAgo(5) });
    expect(calls).toEqual([["hone_admin_studio_facts", { p_studio: "studio-1" }]]);
    expect(STUDIO_ACTIVITY_WINDOW_MS).toBe(86_400_000);
    expect((await activity(hoursAgo(24))).state).toBe("active");
    expect(await activity(hoursAgo(24.1))).toEqual({ state: "inactive", at: hoursAgo(24.1) });
    expect(await activity(null)).toEqual({ state: "inactive", at: null });
  });
  it("a read that failed is unknown, never inactive", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    for (const broken of ["error", "throw", "missing"] as const) expect(await activity(null, broken)).toEqual({ state: "unknown", at: null });
  });
});
describe("signInState", () => {
  it("never shows a failed lookup as never or as a time", () => {
    expect(signInState(null, { ok: false })).toEqual({ state: "account_removed" });
    expect(signInState("u", { ok: false })).toEqual({ state: "unknown" });
    expect(signInState("u", { ok: true, lastSignInAt: null })).toEqual({ state: "never_signed_in" });
    expect(signInState("u", { ok: true, lastSignInAt: "not a date" })).toEqual({ state: "unknown" });
    expect(signInState("u", { ok: true, lastSignInAt: hoursAgo(2) })).toEqual({ state: "signed_in", at: hoursAgo(2) });
  });
});
function staffClient(opts: {
  pracs?: unknown[]; recs?: unknown[]; invites?: unknown[]; inviteErr?: boolean; pracErr?: boolean; users?: Record<string, { last_sign_in_at?: string | null } | "error">;
}) {
  const selects: Record<string, string> = {};
  const filters: Record<string, string> = {};
  const lookups: string[] = [];
  return {
    selects, filters, lookups,
    client: {
      from(table: string) {
        const q: Record<string, unknown> = {};
        q.select = (s: string) => ((selects[table] = s), q);
        q.eq = () => q;
        q.gt = (col: string) => ((filters[table] = col), q);
        q.order = () => q;
        q.limit = async () =>
          table === "pending_invitations"
            ? opts.inviteErr ? { data: null, error: { message: "x" } } : { data: opts.invites ?? [], error: null }
            : table === "practitioners"
            ? opts.pracErr ? { data: null, error: { message: "x" } } : { data: opts.pracs ?? [], error: null }
            : { data: opts.recs ?? [], error: null };
        return q;
      },
      auth: { admin: { getUserById: async (id: string) => {
        lookups.push(id);
        const u = opts.users?.[id];
        return !u || u === "error" ? { data: null, error: { message: "x" } } : { data: { user: u }, error: null };
      } } },
    } as never,
  };
}
describe("loadStaffSignIns", () => {
  it("name and role only: the membership reads select no email or other personal column, and the report carries none", async () => {
    const { client, selects } = staffClient({
      pracs: [{ id: "p1", display_name: "Ada", role: "owner", active: true, user_id: "u1" }],
      recs: [{ id: "r1", display_name: "Bo", active: false, user_id: null }],
      users: { u1: { last_sign_in_at: hoursAgo(3) } },
    });
    const r = await loadStaffSignIns(client, "s");
    expect(selects.practitioners).toBe("id, display_name, role, active, user_id");
    expect(selects.studio_receptionists).toBe("id, display_name, active, user_id");
    expect(r.staff).toEqual([
      { key: "p:p1", displayName: "Ada", role: "owner", active: true, signIn: { state: "signed_in", at: hoursAgo(3) } },
      { key: "r:r1", displayName: "Bo", role: "receptionist", active: false, signIn: { state: "account_removed" } },
    ]);
    expect(JSON.stringify(r)).not.toMatch(/@|u1/);
  });
  it("a failed account lookup is Unknown; a failed membership read is unavailable, never an empty list", async () => {
    const a = await loadStaffSignIns(staffClient({ pracs: [{ id: "p", display_name: "A", role: "practitioner", active: true, user_id: "u" }], users: { u: "error" } }).client, "s");
    expect(a.staff[0].signIn).toEqual({ state: "unknown" });
    expect(await loadStaffSignIns(staffClient({ pracErr: true }).client, "s")).toEqual({ staff: [], truncated: false, unavailable: true, pendingInvites: null });
  });
  it("one lookup per distinct account, and more than the cap is reported as truncated", async () => {
    const same = [1, 2].map((i) => ({ id: `p${i}`, display_name: "A" + i, role: "practitioner", active: true, user_id: "shared" }));
    const c = staffClient({ pracs: same, users: { shared: { last_sign_in_at: hoursAgo(1) } } });
    await loadStaffSignIns(c.client, "s");
    expect(c.lookups).toEqual(["shared"]);
    const many = Array.from({ length: STAFF_SIGN_IN_CAP + 1 }, (_, i) => ({ id: `p${i}`, display_name: "N" + i, role: "practitioner", active: true, user_id: null }));
    const r = await loadStaffSignIns(staffClient({ pracs: many }).client, "s");
    expect(r.truncated).toBe(true);
    expect(r.staff).toHaveLength(STAFF_SIGN_IN_CAP);
  });
});
describe("pending invitations: counted by role only", () => {
  it("a new studio with no accepted staff still shows its pending invitations by role; the read selects the role column alone", async () => {
    const c = staffClient({ invites: [{ role: "owner" }, { role: "receptionist" }, { role: "practitioner" }, { role: "practitioner" }] });
    const r = await loadStaffSignIns(c.client, "s");
    expect(r.staff).toEqual([]);
    expect(r.pendingInvites).toEqual({ owner: 1, practitioner: 2, receptionist: 1, total: 4, truncated: false });
    expect(c.selects.pending_invitations).toBe("role");
    expect(c.filters.pending_invitations).toBe("expires_at");
    expect(JSON.stringify(r)).not.toMatch(/@|email/);
  });
  it("more than the cap pending: flagged truncated and never presented as exact", async () => {
    const many = Array.from({ length: STAFF_SIGN_IN_CAP + 1 }, () => ({ role: "practitioner" }));
    const r = await loadStaffSignIns(staffClient({ invites: many }).client, "s");
    expect(r.pendingInvites?.truncated).toBe(true);
    expect(r.pendingInvites?.total).toBe(STAFF_SIGN_IN_CAP);
    const exact = await loadStaffSignIns(staffClient({ invites: many.slice(0, STAFF_SIGN_IN_CAP) }).client, "s");
    expect(exact.pendingInvites?.truncated).toBe(false);
    const src = readFileSync(path.resolve(__dirname, "../../..", "app/admin/studios/[id]/activity-sections.tsx"), "utf8");
    expect(src).toMatch(/counts\.truncated[\s\S]{0,260}More than \{counts\.total\} invitations pending/);
  });
  it("a failed invitation read is null (unknown), never zero", async () => {
    const r = await loadStaffSignIns(staffClient({ inviteErr: true }).client, "s");
    expect(r.pendingInvites).toBeNull();
  });
  it("the loader reads only pending, unaccepted invitations", () => {
    const src = readFileSync(path.resolve(__dirname, "../../..", "lib/admin/staff-sign-in.ts"), "utf8");
    expect(src).toMatch(/\.from\("pending_invitations"\)[\s\S]{0,200}\.select\("role"\)[\s\S]{0,120}\.eq\("status", "pending"\)/);
  });
});
describe("source pins (operator-only, read-only)", () => {
  const ROOT = path.resolve(__dirname, "../../..");
  const read = (p: string) => readFileSync(path.join(ROOT, p), "utf8");
  it("the two loaders never write, and the page sits under the /admin gate", () => {
    for (const f of ["lib/admin/studio-activity.ts", "lib/admin/staff-sign-in.ts"]) {
      expect(read(f).replace(/^\s*\/\/.*$/gm, "")).not.toMatch(/\.(insert|update|upsert|delete|rpc)\(/);
    }
    expect(read("app/admin/layout.tsx")).toMatch(/isAdmin\(user\)/);
  });
  it("the sections render no email, user id or client content", () => {
    const code = read("app/admin/studios/[id]/activity-sections.tsx").replace(/^\s*\/\/.*$/gm, "");
    expect(code).not.toMatch(/email|userId|user_id/);
  });
});
