import { isValidElement, type ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import type { AppointmentRowProps } from "@/app/(app)/dashboard/appointment-row";
import { ClientEmailProblemNotice } from "@/components/appointment/client-email-problem-notice";

vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined, push: () => undefined, prefetch: () => undefined }),
  usePathname: () => "/dashboard", useSearchParams: () => new URLSearchParams(),
}));
const today = new Date().toISOString().slice(0, 10);
const visit = (id: string) => ({
  id, studio_id: "studio-1", client_id: `client-${id}`, practitioner_id: "prac-1", duration_minutes: 30, status: "completed", notes: null,
  starts_at: `${today}T00:10:00Z`, ends_at: `${today}T00:40:00Z`,
  client: { id: `client-${id}`, name: `Client ${id}`, allergies: null, pronouns: null, email: null }, service: null,
  practitioner: { id: "prac-1", display_name: "Owner", color: null },
});
function fakeClient() {
  const answers = (table: string) => {
    const result = { data: table === "appointments" ? [visit("source"), visit("other")] : [], error: null, count: 0 };
    const proxy: unknown = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (resolve: (v: unknown) => unknown) => Promise.resolve(result).then(resolve);
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: null, error: null });
        return () => proxy;
      },
    });
    return proxy;
  };
  return { from: answers, rpc: answers };
}
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => fakeClient() }));
vi.mock("@/lib/supabase/admin-server", async (orig) => ({ ...(await orig<object>()), createAdminClient: () => fakeClient() }));
vi.mock("@/lib/supabase/queries", async (orig) => ({
  ...(await orig<object>()),
  requirePractitionerWithStudio: async () => ({
    practitioner: { id: "prac-1", role: "owner", display_name: "Owner", email: "owner@example.test" },
    studio: { id: "studio-1", name: "Studio", slug: "studio", timezone: "UTC", practitioner_capacity_enabled: false },
  }),
}));
const { default: DashboardPage } = await import("@/app/(app)/dashboard/page");

function elements(node: unknown, found: ReactElement<Record<string, unknown>>[] = []) {
  if (Array.isArray(node)) node.forEach((n) => elements(n, found));
  else if (isValidElement<Record<string, unknown>>(node)) {
    found.push(node);
    Object.values(node.props).forEach((value) => elements(value, found));
  }
  return found;
}
async function open(search: Record<string, string>) {
  const page = elements(await DashboardPage({ searchParams: Promise.resolve(search) }));
  const rows = page.find((e) => Array.isArray(e.props.rows))!.props.rows as AppointmentRowProps[];
  return { rows, above: page.filter((e) => e.type === ClientEmailProblemNotice).map((e) => e.props.value) };
}
describe("coming back to the dashboard after a rebooking whose client was not emailed", () => {
  it("says so in the row the rebooking started from, and nowhere else", async () => {
    const { rows, above } = await open({ client_email: "not_sent", rebooked: "source" });
    const shown = Object.fromEntries(rows.map((row) => [row.appt.id, row.rebookedEmail]));
    expect(shown).toEqual({ source: "not_sent", other: undefined });
    expect(above).toEqual([]);
  });
  it("says so above the day when that row is not in the list", async () => {
    const { rows, above } = await open({ client_email: "no_address", rebooked: "gone" });
    expect(rows.map((row) => row.rebookedEmail)).toEqual([undefined, undefined]);
    expect(above).toEqual(["no_address"]);
  });
  it("an ordinary visit to the dashboard shows no warning", async () => {
    const { rows, above } = await open({ rebooked: "source" });
    expect(rows.map((row) => row.rebookedEmail)).toEqual([undefined, undefined]);
    expect(above).toEqual([]);
  });
});
