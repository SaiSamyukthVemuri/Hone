import { beforeEach, describe, expect, it, vi } from "vitest";
import { createClient } from "@supabase/supabase-js";
import { isValidElement } from "react";
import * as birthdayQueries from "@/lib/clients/birthday-queries";
const state = vi.hoisted(() => ({
  fail: new Set<string>(),
  active: 0,
  teamReads: [] as URL[],
  onboardingV2: false,
  serviceReads: [] as URL[],
  appt: null as Record<string, unknown> | null,
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }),
  headers: async () => new Headers(),
  draftMode: async () => ({ isEnabled: false }),
}));
const dashboardClient = createClient("https://example.test", "fixture-key", {
  global: { fetch: async (url) => {
    const request = new URL(String(url));
    if (request.pathname.endsWith("/services")) {
      state.serviceReads.push(request);
      return Response.json([{ active: true, name: "Consultation", modality: null, default_duration_minutes: 30 }]);
    }
    state.teamReads.push(request);
    if (state.fail.has("practitioners")) return Response.json({ code: "57014", message: "down" }, { status: 400 });
    const people = [
      { id: "inactive", studio_id: "studio-1", active: false },
      { id: "elsewhere", studio_id: "studio-2", active: true },
      ...Array.from({ length: state.active }, (_, i) => ({ id: `pr-${i + 1}`, studio_id: "studio-1", active: true })),
    ];
    const q = request.searchParams;
    const matches = people.filter(p =>
      (!q.has("studio_id") || q.get("studio_id") === `eq.${p.studio_id}`) &&
      (!q.has("active") || q.get("active") === `eq.${p.active}`),
    );
    return Response.json(matches.slice(0, Number(q.get("limit") ?? matches.length)).map(({ id }) => ({ id })));
  } },
});
function fakeClient() {
  const builder = (key: string) => {
    const settle = () =>
      state.fail.has(key)
        ? { data: null, error: { code: "57014", message: "synthetic read failure" }, count: null }
        : { data: key === "appointments" && state.appt ? [state.appt] : [], error: null, count: 0 };
    const proxy: unknown = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") {
          return (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
            Promise.resolve().then(settle).then(resolve, reject);
        }
        if (prop === "maybeSingle" || prop === "single") {
          return async () => ({ data: null, error: settle().error });
        }
        return () => proxy;
      },
    });
    return proxy;
  };
  return {
    auth: { getUser: async () => ({ data: { user: { id: "user-1" } }, error: null }) },
    from: (table: string) => builder(table),
    rpc: (fn: string) => builder(`rpc:${fn}`),
  };
}
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    const db = fakeClient();
    return { ...db, from: (table: string) =>
      table === "practitioners" || table === "services" ? dashboardClient.from(table) : db.from(table) };
  },
}));
vi.mock("@/lib/supabase/admin-server", async (orig) => ({
  ...(await orig<typeof import("@/lib/supabase/admin-server")>()),
  createAdminClient: () => fakeClient(),
}));
vi.mock("@/lib/supabase/queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/supabase/queries")>()),
  requirePractitionerWithStudio: async () => ({
    practitioner: { id: "prac-1", role: "owner", display_name: "Owner", email: "owner@example.test" },
    studio: { id: "studio-1", name: "Studio", slug: "studio", timezone: "UTC", practitioner_capacity_enabled: false,
      onboarding_v2_enabled: state.onboardingV2 },
  }),
}));
const { default: DashboardPage } = await import("@/app/(app)/dashboard/page");
const { default: NoNextBookingPage } = await import("@/app/(app)/dashboard/no-next-visit/page");
const { default: UnfinishedVisitsPage } = await import("@/app/(app)/dashboard/unfinished/page");
function findProp(node: unknown, name: string, seen = new Set<unknown>()): unknown {
  if (!node || typeof node !== "object" || seen.has(node)) return undefined;
  seen.add(node);
  if (Array.isArray(node)) {
    for (const n of node) {
      const found = findProp(n, name, seen);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  if (isValidElement(node)) {
    const props = node.props as Record<string, unknown>;
    if (name in props) return props[name];
    // The day's visits travel to the list as plain facts, one object for each visit.
    const visit = Array.isArray(props.rows) ? (props.rows as Record<string, unknown>[]).find((row) => name in row) : undefined;
    if (visit) return visit[name];
    return findProp(props.children, name, seen);
  }
  return undefined;
}
async function render() {
  return DashboardPage({ searchParams: Promise.resolve({}) });
}
async function attentionSources() {
  const promise = findProp(await render(), "attentionSources") as Promise<readonly unknown[]> | undefined;
  expect(promise, "attentionSources prop not found").toBeDefined();
  return promise!;
}
beforeEach(() => {
  state.fail = new Set();
  state.active = 0;
  state.teamReads = [];
  state.onboardingV2 = false;
  state.serviceReads = [];
  const now = new Date();
  const at = (h: number) =>
    new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), h, 30)).toISOString();
  state.appt = {
    id: "appt-1", studio_id: "studio-1", client_id: "client-1", practitioner_id: "prac-1",
    starts_at: at(0), ends_at: at(1), status: "confirmed", notes: null,
    client: { id: "client-1", name: "Client A", allergies: null },
    service: { id: "svc-1", name: "Service", modality: "electrolysis" },
    practitioner: { id: "prac-1", display_name: "Owner", color: null },
  };
});
it.each([true, false])("setup and attention use one distinct active service URL with onboarding v2=%s", async enabled => {
  state.onboardingV2 = enabled;
  const [, count] = await attentionSources();
  expect(count).toBe(1);
  expect(state.serviceReads.length).toBeGreaterThan(1);
  expect(new Set(state.serviceReads.map(url => url.href)).size).toBe(1);
  expect(state.serviceReads[0].searchParams.get("select")).toBe("active,name,modality,default_duration_minutes");
});
describe("dashboard roster switch", () => {
  function expectTeamRead() {
    expect(state.teamReads.map(url => Object.fromEntries(url.searchParams))).toEqual([
      { select: "id", studio_id: "eq.studio-1", active: "eq.true", limit: "2" },
    ]);
  }
  it.each([[0, false], [1, false], [2, true], [50, true]] as const)("uses only this studio's %i active practitioners", async (active, team) => {
    state.active = active;
    const page = await render();
    expect(isValidElement(findProp(page, "scopeChoice"))).toBe(team);
    expect(findProp(page, "namesPractitioner")).toBe(team);
    expectTeamRead();
  });
  it("refuses the dashboard if the team check fails and exposes only the safe error code", async () => {
    state.fail.add("practitioners");
    await expect(render()).rejects.toThrow(/^Failed to load practitioners: 57014$/);
  });
  it.each([NoNextBookingPage, UnfinishedVisitsPage])("%s keeps its list but hides the switch if the team check fails", async (Page) => {
    state.appt = null;
    state.active = 2;
    const list = () => Page({ searchParams: Promise.resolve({}) });
    expect(findProp(await list(), "mineHref")).toBeDefined();
    expectTeamRead();
    state.fail.add("practitioners");
    const page = await list();
    expect(findProp(page, "mineHref")).toBeUndefined();
    expect(findProp(page, "data-testid")).toMatch(/^(no-next-booking|unfinished-list)-empty$/);
  });
});
describe("DAT-002 dashboard reads that must refuse rather than show an empty day", () => {
  it("marks only today's birthday clients on today's roster, reusing the monthly read", async () => {
    const now = new Date();
    const month = now.getUTCMonth() + 1;
    const day = now.getUTCDate();
    const nextDay = new Date(now);
    nextDay.setUTCDate(day + 1);
    const read = vi.spyOn(birthdayQueries, "getClientBirthdaysForMonth").mockResolvedValue([
      { id: "client-1", name: "First client", month, day },
      { id: "client-2", name: "Second client", month, day: day === 1 ? 2 : 1 },
    ]);
    try {
      expect(await findProp(await render(), "todayBirthdayIds")).toEqual(new Set(["client-1"]));
      expect(read).toHaveBeenCalledTimes(1);
      const nextRoster = await DashboardPage({ searchParams: Promise.resolve({ day: nextDay.toISOString().slice(0, 10) }) });
      expect(findProp(nextRoster, "todayBirthdayIds")).toBeNull();
    } finally {
      read.mockRestore();
    }
  });
  it("refuses the page when today's appointments cannot be read", async () => {
    state.fail.add("appointments");
    await expect(render()).rejects.toThrow(/Failed to load today's appointments/);
  });
  it("refuses the page when today's intake status cannot be read", async () => {
    state.fail.add("client_intake_forms");
    await expect(render()).rejects.toThrow(/Failed to load intake status/);
  });
});
describe("DAT-002 payment status: unknown is not 'no account'", () => {
  it("a successful empty read means no connected account", async () => {
    const [, , payment] = await attentionSources();
    expect(payment).toEqual({ hasAccount: false, livemode: null, onboardingCompleted: false, payoutsEnabled: false });
  });
  it("a failed read is reported as unknown (unavailable), never as 'no account'", async () => {
    state.fail.add("rpc:get_studio_payment_settings_display");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const [, , payment] = await attentionSources();
      expect(payment).toBe("unavailable");
    } finally {
      log.mockRestore();
    }
  });
});
