import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ gate: vi.fn(async () => ({})), answer: { data: null as unknown, error: null as unknown }, asked: [] as unknown[] }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/require-platform-admin", () => ({ requirePlatformAdmin: h.gate }));
vi.mock("@/lib/admin/business/book-reads", () => ({ loadSample: async () => null }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({ rpc: async (fn: string, args: unknown) => (h.asked.push([fn, args]), h.answer) }) }));

import SupportAccessPage from "@/app/admin/support-access/page";

const row = {
  studio_id: "s1", studio: "Example Studio", timezone: "UTC", id: "x1", operator: "operator@example.test", reason: "The booking page shows no free times", parts: ["schedule"], minutes: 30,
  state: "open", asked_at: "2026-12-05T10:00:00Z", answer_by: "2026-12-12T10:00:00Z", answered_at: "2026-12-05T11:00:00Z", answered_by: "owner@example.test", ends_at: "2026-12-05T11:30:00Z",
  stopped_at: null, stopped_side: null, stopped_by: null, views: [{ part: "schedule", at: "2026-12-05T11:05:00Z" }],
};
const page = async (params: Record<string, string> = {}) => renderToStaticMarkup(await SupportAccessPage({ searchParams: Promise.resolve(params) }));

describe("support access over all studios", () => {
  it("shows who asked, why, what may be seen, who allowed it, when it ends and what was opened", async () => {
    h.answer = { data: { counts: { open: 1, waiting: 2 }, rows: [row] }, error: null };
    const html = await page();
    for (const text of ["Example Studio", "/admin/studios/s1/support", "operator@example.test", "The booking page shows no free times", "Schedule", "Allowed by owner@example.test", "Opened once"]) expect(html, text).toContain(text);
    expect(h.asked.at(-1)).toEqual(["hone_support_overview", { p_group: "open", p_page: 1 }]);
  });
  it("asks for the chosen group and page, and never for a made-up one", async () => {
    h.answer = { data: { counts: { stopped: 30 }, rows: [] }, error: null };
    await page({ show: "stopped", page: "2" });
    expect(h.asked.at(-1)).toEqual(["hone_support_overview", { p_group: "stopped", p_page: 2 }]);
    await page({ show: "toString" });
    expect(h.asked.at(-1)).toEqual(["hone_support_overview", { p_group: "open", p_page: 1 }]);
  });
  it("never shows a failed or strange answer as no access", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    for (const answer of [{ data: null, error: { code: "42883" } }, { data: { counts: {}, rows: [{ ...row, state: "odd" }] }, error: null }, { data: null, error: null }]) {
      h.answer = answer;
      const html = await page();
      expect(html).toContain("An access may still be open.");
      expect(html).toContain("Unknown");
      expect(html).not.toContain("Hone can look at no studio right now");
    }
  });
  it("a person who is no operator sees nothing, and nothing is read", async () => {
    h.asked = [];
    h.gate.mockRejectedValueOnce(new Error("NOT_FOUND"));
    await expect(page()).rejects.toThrow("NOT_FOUND");
    expect(h.asked).toEqual([]);
  });
});
