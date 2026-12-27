import { beforeEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const STUDIO = "11111111-1111-4111-8111-111111111111";
const STAFF = "33333333-3333-4333-8333-333333333333";
const ROW = "00000000-0000-4000-8000-000000000001";
const h = vi.hoisted(() => ({ destination: { kind: "details" } as { kind: string; href?: string } }));
let calls: unknown[][];
let row: unknown;
let role: string;
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`to ${to}`); } }));
vi.mock("@/lib/notifications/resolve-destination", () => ({ resolveDestination: async () => h.destination }));
vi.mock("@/lib/supabase/queries", () => ({ requirePractitionerWithStudio: async () => ({ studio: { id: STUDIO, timezone: "UTC" }, practitioner: { id: STAFF, role, user_id: "u" } }) }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    const q: Record<string, unknown> = {};
    for (const m of ["from", "select", "eq", "not", "or"]) q[m] = (...a: unknown[]) => (calls.push([m, ...a]), q);
    q.maybeSingle = async () => ({ data: row, error: null });
    return q;
  },
}));
import NotificationPage from "@/app/(app)/notifications/[id]/page";

const page = async (id = ROW) => renderToStaticMarkup(await NotificationPage({ params: Promise.resolve({ id }) }));
beforeEach(() => {
  calls = [];
  role = "owner";
  h.destination = { kind: "details" };
  row = { id: ROW, event_type: "new_booking", title: "A synthetic title", body: "Every word of it", created_at: "2026-12-24T10:00:00Z" };
});

it("goes straight to the record", async () => {
  h.destination = { kind: "open", href: "/calendar/a" };
  await expect(page()).rejects.toThrow("to /calendar/a");
});

it("without a record it shows the whole notification, and says when the record is gone or did not open", async () => {
  let html = await page();
  expect(html).toContain("A synthetic title");
  expect(html).toContain("Every word of it");
  expect(html).not.toContain("not available");
  h.destination = { kind: "gone" };
  html = await page();
  expect(html).toContain("Every word of it");
  expect(html).toContain("The record this was about is not available any more.");
  h.destination = { kind: "failed" };
  expect(await page()).toContain("Reload to try again.");
});

it("one that is not this person's, in this studio, is only not available", async () => {
  row = null;
  role = "practitioner";
  const html = await page();
  expect(html).toContain("This notification is not available");
  expect(html).toContain('href="/notifications"');
  expect(calls).toContainEqual(["eq", "studio_id", STUDIO]);
  expect(calls.some((c) => c[0] === "not" && String(c[3]).includes("card_added"))).toBe(true);
  expect(calls.some((c) => c[0] === "or" && String(c[1]).includes(`practitioner_id.eq.${STAFF}`))).toBe(true);
  calls = [];
  expect(await page("not-an-id")).toBe(html);
  expect(calls.some((c) => c[0] === "eq")).toBe(false);
});
