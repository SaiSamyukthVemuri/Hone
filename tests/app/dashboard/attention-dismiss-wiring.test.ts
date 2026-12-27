// @vitest-environment jsdom
import { createRoot } from "react-dom/client";
import { act, createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { openedAttention } from "./helpers/opened-attention";
const role = vi.hoisted(() => ({ value: "owner" }));
const rpc = vi.hoisted(() => vi.fn(async (..._a: unknown[]): Promise<{ data: unknown; error: unknown }> => ({ data: { ok: true, changed: true }, error: null })));
vi.mock("@/lib/supabase/queries", () => ({
  requirePractitionerWithStudio: vi.fn(async () => ({ practitioner: { role: role.value }, studio: { id: "studio-1", timezone: "America/Toronto" } })),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn(async () => ({ rpc })) }));
const loader = vi.hoisted(() => vi.fn());
vi.mock("@/lib/dashboard/unpaid-attention", () => ({ loadUnpaidAttention: loader }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }), redirect: vi.fn() }));
vi.mock("next/link", () => ({ default: (p: { href: string; children?: unknown }) => createElement("a", { href: p.href }, p.children as never), useLinkStatus: () => ({ pending: false }) }));
const { dismissAttentionAction, restoreAttentionAction } = await import("@/app/(app)/dashboard/attention-actions");
const { NeedsAttentionPanel } = await import("@/app/(app)/dashboard/needs-attention-panel");
const { buildNeedsAttention } = await import("@/lib/dashboard/needs-attention-model");
const OWED = { appointmentId: "a1", clientId: "c2", clientName: "Bo Client", endsAt: "2026-11-01T15:00:00Z", balance: { kind: "owed", outstandingCents: 5000, currency: "cad" } };
beforeEach(() => {
  vi.stubEnv("HONE_DASHBOARD_DISMISSALS_ENABLED", "true");
  vi.stubEnv("HONE_DASHBOARD_UNPAID_ENABLED", "true");
  role.value = "owner";
  rpc.mockClear();
  loader.mockReset();
  loader.mockResolvedValue({ ok: true, items: [OWED], windowDays: null, notReturned: 0, unlisted: 0 });
});
describe("dismiss and restore actions are owner-only on the server", () => {
  it("refuse a non-owner before the database is called", async () => {
    role.value = "practitioner";
    expect(await dismissAttentionAction("intake:c1:intake_review", "t1")).toEqual({ ok: false, code: "refused" });
    expect(await restoreAttentionAction("intake:c1:intake_review")).toEqual({ ok: false, code: "refused" });
    expect(rpc).not.toHaveBeenCalled();
  });
  it("refuse malformed keys and tokens without calling the database", async () => {
    for (const [k, t] of [["", "1"], ["a b", "1"], ["x:1", "a;b"], [1, "1"], ["x:1", undefined]]) {
      expect(await dismissAttentionAction(k, t)).toEqual({ ok: false, code: "invalid_item" });
    }
    expect(await restoreAttentionAction("bad key")).toEqual({ ok: false, code: "invalid_item" });
    expect(rpc).not.toHaveBeenCalled();
  });
  it("send exactly the studio, key and token to the owner-only commands", async () => {
    await dismissAttentionAction("intake:c1:intake_review", "t1");
    await restoreAttentionAction("unpaid:a1");
    expect(rpc).toHaveBeenNthCalledWith(1, "dismiss_attention_item", { p_studio: "studio-1", p_item_key: "intake:c1:intake_review", p_instance_token: "t1" });
    expect(rpc).toHaveBeenNthCalledWith(2, "restore_attention_item", { p_studio: "studio-1", p_item_key: "unpaid:a1" });
    expect(loader).not.toHaveBeenCalled();
  });
  it("an unpaid reminder: the server reads what is owed for that one visit and ignores what the browser sent", async () => {
    expect(await dismissAttentionAction("unpaid:a1", "c999999")).toEqual({ ok: true });
    expect(loader).toHaveBeenCalledWith(expect.objectContaining({ studioId: "studio-1", viewerIsOwner: true, windowDays: null, appointmentId: "a1" }));
    expect(rpc).toHaveBeenCalledWith("dismiss_attention_item", { p_studio: "studio-1", p_item_key: "unpaid:a1", p_instance_token: "c5000" });
  });
  it("an unpaid reminder is not dismissed when nothing is owed, the amount is unknown, the read fails or the feature is off", async () => {
    const items = (list: unknown[]) => ({ ok: true, items: list, windowDays: null, notReturned: 0, unlisted: 0 });
    loader.mockResolvedValueOnce(items([]));
    expect(await dismissAttentionAction("unpaid:a1", "1")).toEqual({ ok: false, code: "invalid_item" });
    loader.mockResolvedValueOnce(items([{ ...OWED, balance: { kind: "unavailable" } }]));
    expect(await dismissAttentionAction("unpaid:a1", "1")).toEqual({ ok: false, code: "invalid_item" });
    loader.mockResolvedValueOnce({ ok: false });
    expect(await dismissAttentionAction("unpaid:a1", "1")).toEqual({ ok: false, code: "unavailable" });
    loader.mockRejectedValueOnce(new Error("42501"));
    expect(await dismissAttentionAction("unpaid:a1", "1")).toEqual({ ok: false, code: "unavailable" });
    vi.stubEnv("HONE_DASHBOARD_UNPAID_ENABLED", "false");
    expect(await dismissAttentionAction("unpaid:a1", "1")).toEqual({ ok: false, code: "unavailable" });
    expect(rpc).not.toHaveBeenCalled();
  });
  it("a database refusal or error is a plain code, never ok", async () => {
    rpc.mockResolvedValueOnce({ data: { ok: false, code: "refused" }, error: null });
    expect(await dismissAttentionAction("x:1", "1")).toEqual({ ok: false, code: "refused" });
    rpc.mockResolvedValueOnce({ data: null, error: { code: "42883" } });
    expect(await restoreAttentionAction("x:1")).toEqual({ ok: false, code: "unavailable" });
  });
});
describe("the panel", () => {
  const model = buildNeedsAttention({
    assistant: { items: [], hasItems: false, totalFound: 0, allItems: [], allTotal: 0 } as never,
    intakesAwaitingReview: [{ clientId: "c1", clientName: "Ada Client", submittedAt: "2026-10-30T10:00:00Z" } as never],
    todo: { items: [], moreCount: 0 } as never,
    unpaid: [
      { appointmentId: "a1", clientId: "c2", clientName: "Bo Client", endsAt: "2026-11-01T15:00:00Z", balance: { kind: "owed" } },
      { appointmentId: "a2", clientId: "c3", clientName: "Cy Client", endsAt: "2026-11-01T16:00:00Z", balance: { kind: "unavailable" } },
    ],
  });
  const render = (over: Record<string, unknown> = {}) => openedAttention(createElement(NeedsAttentionPanel, { needs: model, dismissalsEnabled: true, ...over } as never));
  it("owner: Dismiss on dismissable items; an unpaid visit is words only; an unknown balance has no Dismiss", () => {
    const html = render({ isOwner: true });
    expect(html).toContain("Visit not fully paid");
    expect(html).toContain("Payment could not be checked");
    expect(html.match(/data-testid="attention-dismiss"/g)).toHaveLength(2);
    expect(html.replace(/ class="[^"]*"/g, "")).not.toMatch(/[$€£]|\bCAD\b|\bUSD\b|\d+\.\d{2}|amount/i);
  });
  it("dismisses only the selected client's current reminders, using their separate instance tokens", async () => {
    const first = model.clients.find(c => c.clientId === "c1")!;
    const original = first.items[0];
    const second = { ...original, id: "intake:c1:second", stamp: "newer" };
    const needs = { ...model, clients: [{ ...first, items: [original, second] }, ...model.clients.filter(c => c !== first)] };
    const host = document.createElement("div");
    const root = createRoot(host);
    try {
      await act(async () => root.render(createElement(NeedsAttentionPanel, { needs, isOwner: true, dismissalsEnabled: true })));
      const button = host.querySelector<HTMLButtonElement>('button[aria-label="Dismiss 2 current reminders for Ada Client"]');
      expect(button).not.toBeNull();
      await act(async () => { button!.click(); });
      expect(rpc.mock.calls.map(c => (c[1] as { p_item_key: string }).p_item_key)).toEqual([original.id, second.id]);
      expect(rpc.mock.calls[1][1]).toMatchObject({ p_instance_token: "newer" });
    } finally {
      act(() => root.unmount());
    }
  });
  it("non-owner: no Dismiss, no Dismissed view, even if rows were passed", () => {
    const html = render({ isOwner: false, dismissed: [{ itemKey: "k", who: "X", label: "L", detail: null, kind: "studio", href: "/h", actionLabel: "Open" }] });
    expect(html).not.toContain("attention-dismiss");
    expect(html).not.toContain("attention-restore");
  });
  it("owner whose dismissals could not be read: every reminder shown, Dismiss withheld, and it says so", () => {
    const html = render({ isOwner: true, dismissalsUnavailable: true });
    expect(html).not.toContain('data-testid="attention-dismiss"');
    expect(html).toContain('data-testid="attention-dismissals-unavailable"');
  });
  it("owner: says what the unpaid check covers and offers the bounded All outstanding view; says when it is cut", () => {
    const html = render({ isOwner: true, unpaid: { windowDays: 90, notReturned: 3, unlisted: 2 }, unpaidHrefs: { all: "?period=day&unpaid=all", recent: "?period=day" } });
    expect(html).toContain("finished in the last 90 days");
    expect(html).toContain('data-testid="needs-attention-unpaid-capped"');
    expect(html).toContain('href="?period=day&amp;unpaid=all"');
    expect(html).toContain('data-testid="needs-attention-unpaid-unlisted"');
    expect(html).toContain("2 finished visits have no price or payment detail Hone can verify, so they are not listed.");
    const all = render({ isOwner: true, unpaidAll: true, unpaid: { windowDays: null, notReturned: 0, unlisted: 0 }, unpaidHrefs: { all: "?unpaid=all", recent: "?" } });
    expect(all).toContain("all finished appointments with a balance");
    expect(all).not.toContain("needs-attention-unpaid-capped");
    expect(all).not.toContain("needs-attention-unpaid-unlisted");
  });
  it("non-owner: no unpaid window note or toggle", () => {
    expect(render({ isOwner: false, unpaid: { windowDays: 90, notReturned: 0, unlisted: 0 } })).not.toContain("needs-attention-unpaid");
  });
});
