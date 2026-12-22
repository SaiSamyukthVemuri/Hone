import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
const state = vi.hoisted(() => ({
  identity: "active" as "active" | "inactive" | "receptionist",
  inserted: [] as Array<Record<string, unknown>>,
  selects: [] as string[],
  reads: 0,
}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/analytics/server", () => ({ captureServerEvent: () => undefined }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => { throw new Error("privileged client must not be used"); } }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => {
    state.reads++;
    if (state.identity === "receptionist") throw new Error("No active practitioner found for the signed-in user.");
    return {
      practitioner: { id: "p1", role: "practitioner", active: state.identity === "active" },
      studio: { id: "studio-1", timezone: "America/Toronto" },
    };
  },
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => {
      const query: Record<string, unknown> = {
        insert: (row: Record<string, unknown>) => { if (table === "clients") state.inserted.push(row); return query; },
        select: (cols: string) => { state.selects.push(`${table}:${cols}`); return query; },
        single: async () => ({
          data: { id: "c-new", name: String(state.inserted.at(-1)?.name), email: null, phone: null, pronouns: null },
          error: null,
        }),
      };
      return query;
    },
  }),
}));
import { createClientForCalendarBookingAction } from "@/app/(app)/calendar/actions";
function form(name: string): FormData {
  const f = new FormData();
  f.set("name", name);
  return f;
}
beforeEach(() => { state.identity = "active"; state.inserted = []; state.selects = []; state.reads = 0; });
describe("calendar quick-create, per role", () => {
  it("an active practitioner creates the client and gets back exactly five fields, no legal or preferred field", async () => {
    const r = await createClientForCalendarBookingAction(form("Synthetic New Client"));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(Object.keys(r.client).sort()).toEqual(["email", "id", "name", "phone", "pronouns"]);
    expect(state.inserted).toHaveLength(1);
    expect(state.inserted[0]).toMatchObject({ studio_id: "studio-1", name: "Synthetic New Client", created_by: "p1" });
    expect(Object.keys(state.inserted[0]).some((k) => /legal|preferred/i.test(k)), "quick-create writes no legal or preferred name").toBe(false);
    expect(state.selects.join("|")).not.toMatch(/\*|legal/i);
  });
  it("an inactive practitioner is refused and nothing is written", async () => {
    state.identity = "inactive";
    const r = await createClientForCalendarBookingAction(form("Synthetic Name"));
    expect(r).toEqual({ ok: false, error: "Inactive practitioners cannot add clients." });
    expect(state.inserted).toHaveLength(0);
  });
  it("a receptionist has no practitioner identity: the action throws before any write", async () => {
    state.identity = "receptionist";
    await expect(createClientForCalendarBookingAction(form("Synthetic Name"))).rejects.toThrow(/No active practitioner/);
    expect(state.inserted).toHaveLength(0);
    expect(state.selects).toHaveLength(0);
  });
});
describe("the other calendar actions that read a client's name", () => {
  const src = readFileSync("app/(app)/calendar/actions.ts", "utf8");
  it("every clients read in actions.ts lists its columns: no star, no legal identity", () => {
    const reads = [...src.matchAll(/\.from\("clients"\)\s*\.select\("([^"]*)"\)/g)].map((m) => m[1]);
    expect(reads.length, "the booking lookup and the cancellation lookup").toBeGreaterThanOrEqual(2);
    for (const cols of reads) {
      expect(cols).not.toContain("*");
      expect(cols).not.toMatch(/legal/i);
    }
  });
  it("the booking and cancellation lookups read the preferred name and hand the emails the display name, never the stored one", () => {
    const bookLookup = src.indexOf('.select("id, name, preferred_name, email, phone, sms_consent_at, sms_opted_out_at")');
    const cancelLookup = src.indexOf('.select("name, preferred_name, email")');
    expect(bookLookup).toBeGreaterThan(0);
    expect(cancelLookup).toBeGreaterThan(0);
    expect(src).not.toMatch(/\bclient\??\.name\b/);
    expect(src.match(/clientName: clientDisplayName\(client\)/g) ?? []).toHaveLength(2);
  });
});
