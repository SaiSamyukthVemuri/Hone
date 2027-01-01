import { isValidElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  role: "owner",
  overview: undefined as string | undefined,
  onboardingV2: undefined as boolean | undefined,
  reads: [] as string[],
  loaders: [] as string[],
}));
const counted = vi.hoisted(() => (name: string, value: unknown) => async () => {
  state.loaders.push(name);
  return value;
});

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (name === "hone_overview_prac-1" && state.overview ? { name, value: state.overview } : undefined),
    getAll: () => [], has: () => false, set: () => {}, delete: () => {},
  }),
  headers: async () => new Headers(),
  draftMode: async () => ({ isEnabled: false }),
}));
function countingClient() {
  const builder = (key: string) => {
    const proxy: unknown = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") {
          return (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => {
            state.reads.push(key);
            const data = key === "services" ? [{ id: "service-1" }] : [];
            return Promise.resolve({ data, error: null, count: data.length }).then(resolve, reject);
          };
        }
        if (prop === "maybeSingle" || prop === "single") {
          return async () => {
            state.reads.push(key);
            return { data: null, error: null };
          };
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
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => countingClient() }));
vi.mock("@/lib/supabase/admin-server", async (orig) => ({
  ...(await orig<typeof import("@/lib/supabase/admin-server")>()),
  createAdminClient: () => countingClient(),
}));
vi.mock("@/lib/supabase/queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/supabase/queries")>()),
  requirePractitionerWithStudio: async () => ({
    practitioner: { id: "prac-1", role: state.role, display_name: "Person", email: "person@example.test" },
    studio: { id: "studio-1", name: "Studio", slug: "studio", timezone: "UTC", practitioner_capacity_enabled: false, onboarding_v2_enabled: state.onboardingV2 },
  }),
}));
vi.mock("@/lib/dashboard/tile-figures", async (orig) => ({ ...(await orig<object>()), loadDaysAhead: counted("days ahead", null) }));
vi.mock("@/lib/dashboard/open-time", async (orig) => ({ ...(await orig<object>()), loadOpenTime: counted("open time", null) }));
vi.mock("@/lib/dashboard/no-next-visit", async (orig) => ({ ...(await orig<object>()), loadClientsWithNoNextBooking: counted("no next booking", []) }));
vi.mock("@/lib/dashboard/unfinished-visits", async (orig) => ({ ...(await orig<object>()), countUnfinishedVisits: counted("unfinished tile", 0) }));
vi.mock("@/lib/dashboard/personal-charting", async (orig) => ({ ...(await orig<object>()), getPersonalChartedWithin24h: counted("charted within 24 h", null) }));
vi.mock("@/lib/clients/birthday-queries", async (orig) => ({ ...(await orig<object>()), getClientBirthdaysForMonth: counted("birthdays", []) }));
vi.mock("@/lib/calendar/boundary-appointments", async (orig) => ({ ...(await orig<object>()), getBoundaryCrossingAppointments: counted("booked time", []) }));
vi.mock("@/lib/dashboard/practice-metrics", async (orig) => ({
  ...(await orig<object>()),
  getPracticeDashboardMetrics: counted("practice snapshot", { actions: { detailGaps: [] } }),
  getProcedureActionMetrics: counted("record details", { detailGaps: [] }),
}));

const { default: DashboardPage } = await import("@/app/(app)/dashboard/page");
const { Overview, OverviewPart } = await import("@/app/(app)/dashboard/overview");
const { NeedsAttentionSection, SetupReminders } = await import("@/app/(app)/dashboard/secondary-stack");
const { OnboardingSurface } = await import("@/app/(app)/dashboard/onboarding/OnboardingSurface");

function all<P extends object>(node: unknown, type: (props: P) => unknown, found: P[] = []): P[] {
  if (Array.isArray(node)) node.forEach((n) => all(n, type, found));
  else if (isValidElement<P>(node)) {
    const props = node.props;
    if (node.type === type) found.push(props);
    for (const value of Object.values(props)) all(value, type, found);
  }
  return found;
}
async function open(role: "owner" | "practitioner", overview: string | undefined, day?: string) {
  Object.assign(state, { role, overview, reads: [], loaders: [] });
  const page = await DashboardPage({ searchParams: Promise.resolve(day ? { day } : {}) });
  await new Promise((done) => setTimeout(done, 20));
  return { page, loaders: [...state.loaders].sort(), reads: state.reads.length };
}
const OTHER_DAY = new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10);

beforeEach(() => {
  state.onboardingV2 = undefined;
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("dashboard setup reminders", () => {
  it.each([
    ["practitioner", false, false],
    ["practitioner", true, false],
    ["owner", true, false],
    ["owner", false, true],
    ["owner", undefined, true],
  ] as const)("%s with onboarding V2 = %s only reads the checklist when shown", async (role, v2, showSteps) => {
    state.onboardingV2 = v2;
    const { page } = await open(role, undefined);
    const reminders = all(page, SetupReminders);
    const html = reminders.length ? renderToStaticMarkup(await SetupReminders(reminders[0])) : "";
    const [, activeServices] = await all(page, NeedsAttentionSection)[0].attentionSources;
    expect(activeServices).toBe(1);
    expect(reminders).toHaveLength(role === "owner" ? 1 : 0);
    expect(html.includes('data-testid="booking-setup-card"')).toBe(role === "owner");
    expect(all(page, OnboardingSurface)).toHaveLength(role === "owner" && v2 ? 1 : 0);
    expect(html.includes('href="/getting-started"')).toBe(showSteps);
    if (showSteps) expect(html).toContain("4 of 18 steps complete");
    const reminderRead = 1;
    expect(state.reads.filter((key) => key === "record_keeping_disinfectants")).toHaveLength(showSteps ? reminderRead + 1 : reminderRead);
  });
});

describe("a closed overview reads nothing that only the overview shows", () => {
  it.each(["owner", "practitioner"] as const)("%s, today: only the birthdays and the record details stay", async (role) => {
    for (const saved of [undefined, "closed", "anything"]) {
      expect((await open(role, saved)).loaders, String(saved)).toEqual(["birthdays", "record details"]);
    }
  });
  it.each(["owner", "practitioner"] as const)("%s, another day: birthdays stay under the greeting, no booked time", async (role) => {
    expect((await open(role, undefined, OTHER_DAY)).loaders).toEqual(["birthdays", "record details"]);
  });
  it("an open overview reads each of its figures once", async () => {
    expect((await open("owner", "open")).loaders).toEqual(["birthdays", "days ahead", "no next booking", "open time", "practice snapshot", "unfinished tile"]);
    expect((await open("practitioner", "open")).loaders).toEqual(["birthdays", "charted within 24 h", "days ahead", "record details", "unfinished tile"]);
    expect((await open("owner", "open", OTHER_DAY)).loaders).toContain("booked time");
  });
  it("the rest of the page asks the database for the same things, open or closed", async () => {
    const closed = await open("owner", undefined);
    expect(closed.reads).toBeGreaterThan(5);
    expect((await open("owner", "open")).reads).toBe(closed.reads);
  });
});

describe("the server knows the choice before the first paint", () => {
  it.each([["open", true], ["closed", false], [undefined, false]] as const)("saved %s", async (saved, expected) => {
    const { page } = await open("owner", saved);
    expect(all(page, Overview)[0]?.open).toBe(expected);
    expect(all(page, OverviewPart).map((part) => part.part)).toEqual(["tiles", "more"]);
  });
});

it("checks for multiple active practitioners while the appointment roster is pending", async () => {
  const names = await import("@/lib/clients/preferred-name-read");
  const read = names.readWithPreferredName;
  const gate = Promise.withResolvers<void>();
  const blocked = vi.spyOn(names, "readWithPreferredName").mockImplementation(async (attempt) => {
    await gate.promise;
    return read(attempt);
  });
  const reading = open("owner", undefined);
  try {
    await vi.waitFor(() => expect(blocked).toHaveBeenCalled());
    expect(state.reads).toContain("practitioners");
  } finally {
    gate.resolve();
    await reading;
    blocked.mockRestore();
  }
  expect(state.reads.filter(table => table === "practitioners")).toHaveLength(1);
});
