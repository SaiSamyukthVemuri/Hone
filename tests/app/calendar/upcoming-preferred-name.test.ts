import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
vi.mock("server-only", () => ({}));
const h = vi.hoisted(() => ({
  selects: [] as string[],
  hasColumn: true,
  rows: [] as unknown[],
}));
vi.mock("@/lib/supabase/queries", () => ({
  requirePractitionerWithStudio: async () => ({ studio: { id: "studio-a", timezone: "America/Toronto" } }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    const q: unknown = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") {
          return (res: (v: unknown) => unknown) => {
            const sel = h.selects[h.selects.length - 1] ?? "";
            if (!h.hasColumn && sel.includes("preferred_name")) {
              return Promise.resolve({ data: null, error: { code: "42703", message: "column clients.preferred_name does not exist" } }).then(res);
            }
            return Promise.resolve({ data: h.rows, error: null }).then(res);
          };
        }
        return (...args: unknown[]) => { if (prop === "select") h.selects.push(String(args[0])); return q; };
      },
    });
    return { from: () => q };
  },
}));
const row = (client: Record<string, unknown>) => ({
  id: "a1", starts_at: "2026-11-02T15:00:00.000Z", duration_minutes: 45,
  client, service: { name: "Consult" },
});
async function render() {
  const mod = await import("@/app/(app)/calendar/upcoming/page");
  return renderToStaticMarkup(await mod.default());
}
describe("upcoming list names", () => {
  beforeEach(() => { h.selects.length = 0; h.hasColumn = true; h.rows = []; });
  it("requests only list fields and shows the preferred name when set", async () => {
    h.rows = [row({ name: "Legal Synthetic", preferred_name: "Sam" })];
    const html = await render();
    expect(html).toContain('href="/calendar/a1"');
    expect(html).toContain("Sam · Consult");
    expect(html).toContain("45 min");
    expect(html).not.toContain("Legal Synthetic");
    expect(h.selects.map((s) => s.replace(/\s/g, ""))).toEqual([
      "id,starts_at,duration_minutes,client:clients(preferred_name,name),service:services(name)",
    ]);
  });
  it("on a database without the column, retries once without it and shows the stored name", async () => {
    h.hasColumn = false;
    h.rows = [row({ name: "Legal Synthetic" })];
    const html = await render();
    expect(html).toContain("Legal Synthetic");
    expect(h.selects).toHaveLength(2);
    expect(h.selects[0]).toContain("preferred_name");
    expect(h.selects[1].replace(/\s/g, "")).toBe(
      "id,starts_at,duration_minutes,client:clients(name),service:services(name)",
    );
  });
});
