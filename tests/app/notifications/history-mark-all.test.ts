import { beforeEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const STUDIO = "11111111-1111-4111-8111-111111111111";
const STAFF = "33333333-3333-4333-8333-333333333333";
let shown: { id: string; read_at: string | null }[];
let older: { id: string }[];
let olderReads: unknown[][][];
let olderFails: boolean;
vi.mock("@/lib/supabase/queries", () => ({ requirePractitionerWithStudio: async () => ({ studio: { id: STUDIO, name: "Synthetic", timezone: "UTC" }, practitioner: { id: STAFF, role: "practitioner" } }) }));
vi.mock("@/lib/notifications/disinfectant-alerts", () => ({ checkOverdueDisinfectantAlerts: async () => ({ status: "ok", alerts: [] }) }));
vi.mock("@/app/(app)/notifications/actions", () => ({ markAllNotificationsAsReadAction: async () => ({ ok: true, updated: 0 }) }));
vi.mock("@/app/(app)/notifications/HistoryRow", () => ({ HistoryRow: () => null }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: () => {
      const calls: unknown[][] = [];
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "is", "lte", "order", "range", "limit", "not", "or"]) q[m] = (...a: unknown[]) => (calls.push([m, ...a]), q);
      q.then = (resolve: (v: unknown) => unknown) => {
        const asksOlder = calls.some((c) => c[0] === "is");
        if (asksOlder) olderReads.push(calls);
        return resolve({ data: asksOlder ? (olderFails ? null : older) : shown, error: asksOlder && olderFails ? { code: "57014", message: "synthetic" } : null });
      };
      return q;
    },
  }),
}));
import NotificationsPage from "@/app/(app)/notifications/page";

const rows = (n: number, read: boolean) => Array.from({ length: n }, (_, i) => ({ id: String(i), title: "t", body: null, created_at: "2026-12-24T10:00:00Z", read_at: read ? "2026-12-24T11:00:00Z" : null }));
const html = async (page?: string) => renderToStaticMarkup(await NotificationsPage({ searchParams: Promise.resolve({ page }) }));
beforeEach(() => { shown = rows(101, true); older = []; olderReads = []; olderFails = false; });

it("offers Mark all as read when only older notifications are unread, within what this person may see", async () => {
  older = [{ id: "old" }];
  expect(await html()).toContain("Mark all as read");
  expect(olderReads[0]).toContainEqual(["eq", "studio_id", STUDIO]);
  expect(olderReads[0]).toContainEqual(["lte", "created_at", "2026-12-24T10:00:00Z"]);
  expect(olderReads[0]!.some((c) => c[0] === "or" && String(c[1]).includes(`practitioner_id.eq.${STAFF}`))).toBe(true);
});

it("still offers it, and logs only the code, when it cannot tell whether older ones are unread", async () => {
  olderFails = true;
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  expect(await html()).toContain("Mark all as read");
  expect(warn.mock.calls).toEqual([["[notifications]", { event: "older_unread_read_failed", code: "57014" }]]);
  warn.mockRestore();
});

it("hides it when nothing is unread, and looks further only when it has to", async () => {
  expect(await html()).not.toContain("Mark all as read");
  expect(olderReads).toHaveLength(1);
  shown = rows(5, true);
  expect(await html()).not.toContain("Mark all as read");
  shown = rows(101, false);
  expect(await html()).toContain("Mark all as read");
  expect(olderReads).toHaveLength(1);
});
