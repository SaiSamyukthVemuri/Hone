// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { IntakeAwaitingReview } from "@/lib/dashboard/intakes-awaiting-review";
import { openedAttention } from "./helpers/opened-attention";

const h = vi.hoisted(() => ({
  role: "owner",
  loader: vi.fn(),
  rpc: vi.fn(),
  stored: [] as Array<{ itemKey: string; instanceToken: string }>,
}));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }), redirect: vi.fn() }));
vi.mock("next/link", () => ({
  default: (p: { href: string; children?: unknown }) => createElement("a", { href: p.href }, p.children as never),
  useLinkStatus: () => ({ pending: false }),
}));
vi.mock("@/lib/supabase/queries", () => ({
  requirePractitionerWithStudio: vi.fn(async () => ({ practitioner: { role: h.role }, studio: { id: "studio-1", timezone: "America/Toronto" } })),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn(async () => ({ rpc: h.rpc })) }));
vi.mock("@/lib/dashboard/unpaid-attention", () => ({ loadUnpaidAttention: h.loader, UNPAID_DEFAULT_WINDOW_DAYS: 90 }));
vi.mock("@/lib/dashboard/attention-dismissal-store", () => ({
  loadMyDismissals: vi.fn(async () => ({ ok: true, rows: h.stored, capped: false })),
  restoreResolvedDismissals: vi.fn(async () => undefined),
}));

const { NeedsAttentionSection, loadAttentionCount } = await import("@/app/(app)/dashboard/secondary-stack");
const { dismissAttentionAction } = await import("@/app/(app)/dashboard/attention-actions");

const owes = (outstandingCents: number) => ({
  ok: true,
  items: [{ appointmentId: "a1", clientId: "c1", clientName: "Bo Client", endsAt: "2026-11-01T15:00:00Z", balance: { kind: "owed", outstandingCents, currency: "cad" } }],
  windowDays: 90,
  notReturned: 0,
  unlisted: 0,
});
const NOTHING_OWED = { ok: true, items: [], windowDays: null, notReturned: 0, unlisted: 0 };

function dashboardProps(intakes: IntakeAwaitingReview[] = []): Parameters<typeof NeedsAttentionSection>[0] {
  return {
    isOwner: true,
    todayLocal: "2026-11-02",
    studioId: "studio-1",
    studioTimezone: "America/Toronto",
    practitionerId: null,
    unpaidAll: false,
    unpaidHrefs: { all: "?unpaid=all", recent: "?" },
    attentionSources: Promise.resolve([intakes, 1, null] as const),
    staffManaged: Promise.resolve(false),
    procedureActions: Promise.resolve({ reviewedSessions: 0, incompleteRecords: 0, missingProbeLots: 0, aftercareNotMarked: 0, recordsMissingDetails: 0, detailGaps: [] }),
    upcomingVisitClients: Promise.resolve(new Set<string>()),
    followUpAssistant: Promise.resolve({ items: [], hasItems: false, totalFound: 0 }),
    expiringSupplies: Promise.resolve([]),
    disinfectantNotices: Promise.resolve({ status: "ok" as const, alerts: [] }),
  };
}

async function dashboard(outstandingCents: number): Promise<{ html: string; props: string; listed: boolean }> {
  h.loader.mockResolvedValue(owes(outstandingCents));
  const el = await NeedsAttentionSection(dashboardProps());
  const html = openedAttention(el);
  return { html, props: JSON.stringify(el.props), listed: html.includes('data-attention-issue="unpaid"') };
}

beforeEach(() => {
  vi.stubEnv("HONE_DASHBOARD_DISMISSALS_ENABLED", "true");
  vi.stubEnv("HONE_DASHBOARD_UNPAID_ENABLED", "true");
  h.role = "owner";
  h.stored = [];
  h.loader.mockReset();
  h.rpc.mockReset();
  h.rpc.mockResolvedValue({ data: { ok: true, changed: true }, error: null });
});

describe("a reminder dismissed before this change, stored as the owed cents", () => {
  beforeEach(() => { h.stored = [{ itemKey: "unpaid:a1", instanceToken: "c5000" }]; });

  it("sends only the panel fields and keeps every visible card and the dismissed visit available on expansion", async () => {
    h.loader.mockResolvedValue(owes(5000));
    const props = dashboardProps(Array.from({ length: 5 }, (_, i) => ({
      clientId: `review-${i}`, clientName: `Client ${i}`, submittedAt: "2026-11-01T10:00:00Z",
    })));
    const panel = await NeedsAttentionSection(props);
    expect(Object.keys(panel.props.needs).sort()).toEqual([
      "clients", "detailsWindow", "notReturnedCount", "studioItems", "unavailableChecks",
    ]);
    expect(await loadAttentionCount(props)).toEqual({ clients: 5, items: 5 });

    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const host = document.createElement("div");
    const root = createRoot(host);
    const click = (id: string) => act(async () => host.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!.click());
    try {
      act(() => root.render(panel));
      expect(host.querySelectorAll("[data-attention-client]")).toHaveLength(4);
      await click("needs-attention-toggle");
      expect(host.querySelectorAll("[data-attention-client]")).toHaveLength(5);
      expect(host.querySelector('a[href="/clients/review-4/intake"]')).not.toBeNull();
      expect(host.querySelector('[data-attention-issue="unpaid"]')).toBeNull();
      await click("attention-dismissed-toggle");
      expect(host.querySelector('a[href="/calendar/a1"]')).not.toBeNull();
      await click("attention-restore");
      expect(h.rpc).toHaveBeenCalledWith("restore_attention_item", { p_studio: "studio-1", p_item_key: "unpaid:a1" });
    } finally {
      act(() => root.unmount());
      vi.unstubAllGlobals();
    }
  });

  it.each([5000, 4999, 1])("stays dismissed while %i cents are owed", async (cents) => {
    const d = await dashboard(cents);
    expect(d.listed).toBe(false);
    expect(d.html).toContain("Dismissed (1)");
  });

  it.each([5001, 8500])("comes back when the amount owed rises to %i cents", async (cents) => {
    const d = await dashboard(cents);
    expect(d.listed).toBe(true);
    expect(d.html).not.toContain("Dismissed (1)");
  });

  it.each([4321, 5000, 8765])("neither the page nor the data sent to the browser carries the amount (%i cents)", async (cents) => {
    const d = await dashboard(cents);
    expect(d.html + d.props).not.toMatch(/4321|5000|8765|43\.21|50\.00|87\.65|cents|currency/i);
  });

  it("a token that is not an amount never hides the reminder", async () => {
    for (const instanceToken of ["1", "owed", "c", "c-1", "5000", "unknown"]) {
      h.stored = [{ itemKey: "unpaid:a1", instanceToken }];
      expect((await dashboard(5000)).listed, instanceToken).toBe(true);
    }
  });
});

describe("a dismissal made now is stored in the form already in the database", () => {
  it("writes the owed cents, and the next page hides the reminder", async () => {
    h.loader.mockResolvedValue(owes(5000));
    expect(await dismissAttentionAction("unpaid:a1", "1")).toEqual({ ok: true });
    const sent = h.rpc.mock.calls[0][1] as { p_item_key: string; p_instance_token: string };
    expect(sent).toMatchObject({ p_item_key: "unpaid:a1", p_instance_token: "c5000" });
    h.stored = [{ itemKey: sent.p_item_key, instanceToken: sent.p_instance_token }];
    expect((await dashboard(5000)).listed).toBe(false);
  });
});

describe("the dismiss action cannot be used to find the amount", () => {
  const TOKENS = ["1", "c0", "c4999", "c5000", "c5001", "c999999999999", "c5000x"];

  it("an old tab's token, or a guess, gets the same answer and stores the same thing", async () => {
    h.loader.mockResolvedValue(owes(5000));
    for (const token of TOKENS) expect(await dismissAttentionAction("unpaid:a1", token), token).toEqual({ ok: true });
    expect(new Set(h.rpc.mock.calls.map((c) => JSON.stringify(c))).size).toBe(1);
  });

  it("the answer and the number of calls are the same whatever is owed", async () => {
    const seen = new Set<string>();
    for (const cents of [1, 5000, 999999]) {
      h.loader.mockClear();
      h.rpc.mockClear();
      h.loader.mockResolvedValue(owes(cents));
      const answer = await dismissAttentionAction("unpaid:a1", "1");
      seen.add(JSON.stringify([answer, h.loader.mock.calls.length, h.rpc.mock.calls.length]));
    }
    expect([...seen]).toEqual([JSON.stringify([{ ok: true }, 1, 1])]);
  });

  it("a refusal or an error is one fixed code, also when the database text names the amount", async () => {
    const leaky = { code: "23514", message: "bad token c5000", details: "Failing row contains (unpaid:a1, c5000)" };
    h.loader.mockResolvedValue(owes(5000));
    h.rpc.mockResolvedValueOnce({ data: null, error: leaky });
    expect(await dismissAttentionAction("unpaid:a1", "1")).toEqual({ ok: false, code: "unavailable" });
    h.rpc.mockResolvedValueOnce({ data: { ok: false, code: "c5000", detail: "c5000" }, error: null });
    expect(await dismissAttentionAction("unpaid:a1", "1")).toEqual({ ok: false, code: "unavailable" });
    h.loader.mockRejectedValueOnce(new Error("owed 5000"));
    expect(await dismissAttentionAction("unpaid:a1", "1")).toEqual({ ok: false, code: "unavailable" });
  });

  it("a changed key gets the same answer for a paid visit, another studio's visit and one that does not exist", async () => {
    h.loader.mockResolvedValue(NOTHING_OWED);
    for (const key of ["unpaid:paid", "unpaid:other-studio", "unpaid:missing", "unpaid:a1:x"]) {
      expect(await dismissAttentionAction(key, "c5000"), key).toEqual({ ok: false, code: "invalid_item" });
    }
    expect(h.loader.mock.calls.every(([o]) => (o as { studioId: string }).studioId === "studio-1")).toBe(true);
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it("a team member is refused before any amount is read", async () => {
    h.role = "practitioner";
    for (const token of TOKENS) expect(await dismissAttentionAction("unpaid:a1", token)).toEqual({ ok: false, code: "refused" });
    expect(h.loader).not.toHaveBeenCalled();
    expect(h.rpc).not.toHaveBeenCalled();
  });
});
