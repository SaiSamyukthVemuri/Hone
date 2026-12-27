import { beforeEach, describe, expect, it, vi } from "vitest";
const runtime = vi.hoisted(() => ({
  from: vi.fn(), rpc: vi.fn(), revalidate: vi.fn(), analytics: vi.fn(), clientSessions: [] as Array<Record<string, unknown>>, perTreatment: undefined as boolean | undefined,
}));
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => { throw new Error(`REDIRECT:${url}`); },
  notFound: () => { throw new Error("NOT_FOUND"); },
}));
vi.mock("next/cache", () => ({ revalidatePath: runtime.revalidate }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ from: runtime.from, rpc: runtime.rpc }) }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({ practitioner: { id: "practitioner" }, studio: { id: "studio", separate_chart_per_treatment: runtime.perTreatment } }),
  requirePractitionerWithStudio: async () => ({ practitioner: { id: "practitioner" }, studio: { id: "studio", timezone: "UTC", separate_chart_per_treatment: runtime.perTreatment } }),
  getClientById: async () => ({ client: { id: "client", name: "Client" }, sessions: runtime.clientSessions }),
}));
vi.mock("@/lib/sessions/last-treatment-loader", () => ({ loadLastChartedTreatment: async () => ({ treatment: null, unavailable: false }) }));
vi.mock("@/lib/client-pinned-notes/queries", () => ({ getPinnedNotesForClient: async () => [] }));
vi.mock("@/lib/analytics/server", () => ({ captureServerEvent: runtime.analytics }));
vi.mock("@/lib/observability/perf-timing", () => ({ timed: async (_name: string, fn: () => unknown) => fn(), startPerfSpan: () => ({ end: vi.fn() }) }));
import { startSessionAction } from "../../../../app/(app)/clients/[id]/sessions/new/actions";
import NewSessionPage from "../../../../app/(app)/clients/[id]/sessions/new/page";

const visit = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
let linkedCharts: Array<{ id: string; started_at: string | null; deleted_at: string | null; record_status?: string; modality?: string }>;
beforeEach(() => {
  vi.clearAllMocks();
  linkedCharts = [];
  runtime.clientSessions = [];
  runtime.perTreatment = undefined;
  runtime.rpc.mockResolvedValue({ data: [{ session_id: "new-chart", reused: false }], error: null });
  runtime.from.mockImplementation((table: string) => {
    const chain = {
      select: vi.fn(() => chain),
      eq: vi.fn(() => chain),
      maybeSingle: vi.fn(async () => table === "sessions"
        ? { data: { appointment_id: visit }, error: null }
        : { data: { id: visit, studio_id: "studio", client_id: "client", practitioner_id: "practitioner", status: "completed", ends_at: "2020-01-01T00:00:00Z", sessions: linkedCharts }, error: null }),
    };
    return chain;
  });
});
function form(modality: "electrolysis" | "laser") {
  const data = new FormData();
  data.set("client_id", "client");
  data.set("modality", modality);
  data.set("appointment_id", visit);
  return data;
}

describe("HON-11: one chart per visit, enforced by the server", () => {
  it.each(["electrolysis", "laser"] as const)(
    "a stale chart page submitted after checkout opened the visit's chart (any time later, %s) opens that chart and starts no second one",
    async (modality) => {
      linkedCharts = [{ id: "paid-chart", started_at: "2026-12-12T15:00:00.000Z", deleted_at: null }];
      await expect(startSessionAction(form(modality))).rejects.toThrow(`REDIRECT:/clients/client/sessions/paid-chart?asked=${modality}`);
      expect(runtime.rpc).not.toHaveBeenCalled();
      expect(runtime.analytics).not.toHaveBeenCalled();
    },
  );
  it("a removed chart does not count, so the visit can be charted again", async () => {
    linkedCharts = [{ id: "removed", started_at: "2026-12-12T15:00:00.000Z", deleted_at: "2026-12-12T16:00:00.000Z" }];
    await expect(startSessionAction(form("electrolysis"))).rejects.toThrow("REDIRECT:/clients/client/sessions/new-chart");
    expect(runtime.rpc).toHaveBeenCalledTimes(1);
  });
  it("a voided chart does not count either", async () => {
    linkedCharts = [{ id: "voided", started_at: "2026-12-12T15:00:00.000Z", deleted_at: null, record_status: "void" }];
    await expect(startSessionAction(form("electrolysis"))).rejects.toThrow(/^REDIRECT:\/clients\/client\/sessions\/new-chart$/);
  });
  it("somebody else was a moment faster: their chart opens and the link says what was asked", async () => {
    runtime.rpc.mockResolvedValue({ data: [{ session_id: "their-chart", reused: true }], error: null });
    await expect(startSessionAction(form("laser"))).rejects.toThrow("REDIRECT:/clients/client/sessions/their-chart?asked=laser");
  });
  it("the visit's chart link reopens the chart already linked to it", async () => {
    runtime.clientSessions = [{ id: "paid-chart", appointment_id: visit, deleted_at: null, started_at: "2026-12-12T15:00:00.000Z" }];
    await expect(NewSessionPage({ params: Promise.resolve({ id: "client" }), searchParams: Promise.resolve({ appointment_id: visit }) }))
      .rejects.toThrow("REDIRECT:/clients/client/sessions/paid-chart");
  });
});

describe("one chart for each treatment, when the studio chose it", () => {
  const electrolysis = { id: "e-chart", appointment_id: visit, modality: "electrolysis", deleted_at: null, started_at: "2026-12-12T15:00:00.000Z" };
  const page = () => NewSessionPage({ params: Promise.resolve({ id: "client" }), searchParams: Promise.resolve({ appointment_id: visit }) });
  function picker(node: unknown): { charted?: string[] } | null {
    if (!node || typeof node !== "object") return null;
    if (Array.isArray(node)) return node.map(picker).find(Boolean) ?? null;
    const props = (node as { props?: Record<string, unknown> }).props;
    if (!props) return null;
    return "charted" in props ? (props as { charted: string[] }) : picker(props.children);
  }
  beforeEach(() => { runtime.perTreatment = true; });

  it("the same treatment opens its chart, and the other treatment starts its own", async () => {
    linkedCharts = [electrolysis];
    await expect(startSessionAction(form("electrolysis"))).rejects.toThrow("REDIRECT:/clients/client/sessions/e-chart?asked=electrolysis");
    expect(runtime.rpc).not.toHaveBeenCalled();
    await expect(startSessionAction(form("laser"))).rejects.toThrow(/^REDIRECT:\/clients\/client\/sessions\/new-chart$/);
    expect(runtime.rpc).toHaveBeenCalledTimes(1);
  });
  it("the start page offers both while one is missing, and says which one exists", async () => {
    runtime.clientSessions = [electrolysis];
    expect(picker(await page())?.charted).toEqual(["electrolysis"]);
  });
  it("with both charts the start page opens the newest", async () => {
    runtime.clientSessions = [electrolysis, { ...electrolysis, id: "l-chart", modality: "laser", started_at: "2026-12-12T16:00:00.000Z" }];
    await expect(page()).rejects.toThrow("REDIRECT:/clients/client/sessions/l-chart");
  });
  it("switched off again, a visit with both charts opens the newest for either treatment", async () => {
    runtime.perTreatment = false;
    linkedCharts = [electrolysis, { ...electrolysis, id: "l-chart", modality: "laser", started_at: "2026-12-12T16:00:00.000Z" }];
    for (const modality of ["electrolysis", "laser"] as const) {
      await expect(startSessionAction(form(modality))).rejects.toThrow(`REDIRECT:/clients/client/sessions/l-chart?asked=${modality}`);
    }
    expect(runtime.rpc).not.toHaveBeenCalled();
  });
});
