import { describe, expect, it, vi } from "vitest";

type Row = { id: string; version: number; state: string; source: string; content: unknown; branding_override: unknown; created_at: string; published_at: string | null; studio_id: string; template_key: string };
const rows: Row[] = [];
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: () => {
      let out = [...rows];
      let limit = Infinity;
      const q = {
        select: () => q,
        eq: (col: keyof Row, val: unknown) => ((out = out.filter((r) => r[col] === val)), q),
        in: (col: keyof Row, vals: unknown[]) => ((out = out.filter((r) => vals.includes(r[col]))), q),
        order: (col: keyof Row, opts: { ascending: boolean }) => ((out = out.sort((a, b) => (opts.ascending ? 1 : -1) * ((a[col] as number) - (b[col] as number)))), q),
        limit: (n: number) => ((limit = n), q),
        then: (resolve: (v: { data: Row[]; error: null }) => unknown) => resolve({ data: out.slice(0, limit), error: null }),
      };
      return q;
    },
  }),
}));

const { loadTemplateState } = await import("@/lib/email/templates-store");
const { TEMPLATES } = await import("@/lib/email/render/registry");

describe("loading a template's draft and published versions", () => {
  it("finds the saved draft even when more than 50 newer versions were published since", async () => {
    const content = (subject: string) => ({ ...TEMPLATES.appointment_reminder.defaultContent(), subject: [{ type: "text", text: subject }] });
    const base = { studio_id: "s1", template_key: "appointment_reminder", branding_override: null, created_at: "2026-12-17T00:00:00Z", source: "edit" };
    rows.push({ ...base, id: "draft", version: 3, state: "draft", content: content("Saved draft"), published_at: null });
    for (let v = 4; v <= 60; v++) rows.push({ ...base, id: `v${v}`, version: v, state: v === 60 ? "published" : "superseded", content: content(`Version ${v}`), published_at: "2026-12-17T00:00:00Z" });
    const state = await loadTemplateState("s1", "appointment_reminder");
    expect(state.draftVersion).toBe(3);
    expect(state.publishedVersion).toBe(60);
    expect(state.content.subject).toEqual([{ type: "text", text: "Saved draft" }]);
    expect(state.history.length).toBeLessThanOrEqual(50);
  });
});
