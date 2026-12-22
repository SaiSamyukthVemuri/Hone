import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/app/(app)/dashboard/attention-actions", () => ({ dismissAttentionAction: vi.fn(), restoreAttentionAction: vi.fn() }));
vi.mock("@/lib/dashboard/attention-dismissal-store", () => ({ loadMyDismissals: vi.fn(async () => ({ ok: false })) }));
vi.mock("@/lib/dashboard/dismissals-gate", () => ({ dashboardDismissalsEnabled: () => false }));
vi.mock("@/lib/dashboard/unpaid-gate", () => ({ dashboardUnpaidEnabled: () => true }));
const unpaid = vi.hoisted(() => ({ calls: [] as unknown[] }));
vi.mock("@/lib/dashboard/unpaid-attention", () => ({
  UNPAID_DEFAULT_WINDOW_DAYS: 90,
  loadUnpaidAttention: vi.fn(async (opts: unknown) => {
    unpaid.calls.push(opts);
    return { ok: true, items: [], notReturned: 0, windowDays: 90, unlisted: 0 };
  }),
}));
vi.mock("next/link", () => ({
  default: (p: { href: string; children?: unknown }) => createElement("a", { href: p.href }, p.children as never),
  useLinkStatus: () => ({ pending: false }),
}));
const { NeedsAttentionSection, NeedsAttentionHeadingCount, loadAttentionCount } = await import("@/app/(app)/dashboard/secondary-stack");
const ME = "p-me";
const gap = (n: number, practitionerId: string) => ({
  sessionId: `s${n}`,
  clientId: `c${n}`,
  clientName: `Client ${n}`,
  startedAt: `2026-11-0${n}T15:00:00.000Z`,
  practitionerId,
});
const GAPS = [gap(1, ME), gap(2, "p-sv1"), gap(3, "p-sv2")];
function props(over: { practitionerId: string | null; isOwner?: boolean; supplies?: unknown[] }) {
  const p = {
    isOwner: over.isOwner ?? false,
    todayLocal: "2026-11-10",
    studioId: "studio-1",
    studioTimezone: "America/Toronto",
    unpaidAll: false,
    unpaidHrefs: { all: "?unpaid=all", recent: "?" },
    practitionerId: over.practitionerId,
    attentionSources: Promise.resolve([[], 1, null, []]),
    staffManaged: Promise.resolve(false),
    procedureActions: Promise.resolve({
      reviewedSessions: 100,
      incompleteRecords: 3,
      missingProbeLots: 0,
      aftercareNotMarked: 0,
      recordsMissingDetails: 3,
      detailGaps: GAPS,
    }),
    upcomingVisitClients: Promise.resolve(new Set<string>()),
    followUpAssistant: Promise.resolve({ items: [], hasItems: false, totalFound: 0 }),
    expiringSupplies: Promise.resolve(over.supplies ?? []),
    disinfectantNotices: Promise.resolve({ status: "ok", alerts: [] }),
  };
  return p as never;
}
const inner = async (el: { props: unknown }) => {
  const child = (el.props as { children: { type: (p: unknown) => Promise<unknown>; props: unknown } }).children;
  return renderToStaticMarkup((await child.type(child.props)) as never);
};
const render = async (p: never) => ({
  panel: renderToStaticMarkup((await NeedsAttentionSection(p)) as never),
  count: await inner(NeedsAttentionHeadingCount(p) as never),
});
beforeEach(() => {
  unpaid.calls.length = 0;
});
describe("Needs attention under Mine: record-details gaps are the viewer's own", () => {
  it("Mine lists and counts only the viewer's session, not a colleague's", async () => {
    const { panel, count } = await render(props({ practitionerId: ME }));
    expect(panel).toContain("/clients/c1/sessions/s1");
    expect(panel).not.toContain("/clients/c2/sessions/s2");
    expect(panel).not.toContain("/clients/c3/sessions/s3");
    expect(count).toContain("1 client, 1 item");
  });
  it("an owner on Mine is scoped the same way", async () => {
    const { panel, count } = await render(props({ practitionerId: ME, isOwner: true }));
    expect(panel).not.toContain("/clients/c2/sessions/s2");
    expect(panel).not.toContain("/clients/c3/sessions/s3");
    expect(count).toContain("1 client, 1 item");
  });
  it("Everyone is unchanged: every practitioner's gap is listed and counted", async () => {
    const { panel, count } = await render(props({ practitionerId: null }));
    for (const n of [1, 2, 3]) expect(panel).toContain(`/clients/c${n}/sessions/s${n}`);
    expect(count).toContain("3 clients, 3 items");
  });
});
describe("the clients needing attention tile", () => {
  it.each([["Everyone", null], ["Mine", ME]])("counts the clients and items the panel's own heading counts under %s", async (_scope, practitionerId) => {
    const p = props({ practitionerId, isOwner: true });
    const tile = (await loadAttentionCount(p))!;
    const { panel, count } = await render(p);
    expect(tile.clients).toBeGreaterThan(0);
    expect(count).toContain(`${tile.clients} ${tile.clients === 1 ? "client" : "clients"}, ${tile.items} ${tile.items === 1 ? "item" : "items"}`);
    expect(panel.match(/data-attention-client="c/g)).toHaveLength(tile.clients);
  });
  it("is not known when a check behind the panel failed, so it is never a zero", async () => {
    const p = { ...(props({ practitionerId: null, isOwner: true }) as Record<string, unknown>), attentionSources: Promise.resolve(["unavailable", 1, null, []]) } as never;
    expect(await loadAttentionCount(p)).toBeNull();
    expect((await render(p)).count).toContain("Unavailable");
  });
});
describe("Needs attention under Mine: unpaid finished visits are the owner's own", () => {
  it("an owner on Mine asks the unpaid loader for their own appointments only; Everyone asks for the studio's", async () => {
    await render(props({ practitionerId: ME, isOwner: true }));
    expect(unpaid.calls.length).toBeGreaterThan(0);
    for (const c of unpaid.calls) expect(c).toMatchObject({ practitionerId: ME });
    unpaid.calls.length = 0;
    await render(props({ practitionerId: null, isOwner: true }));
    expect(unpaid.calls.length).toBeGreaterThan(0);
    for (const c of unpaid.calls) expect((c as { practitionerId?: unknown }).practitionerId ?? null).toBeNull();
  });
});
describe("Needs attention under Mine: studio-wide alerts stay (preservation guard)", () => {
  it("an expired supply is shown and counted under Mine as under Everyone", async () => {
    const supplies = [{ id: "sup-1", item_description: "Sterile probes", manufacturer_name: "Maker", expiry_date: "2026-10-01" }];
    for (const practitionerId of [ME, null]) {
      const { panel } = await render(props({ practitionerId, supplies }));
      expect(panel).toContain("Sterile probes");
    }
  });
});
