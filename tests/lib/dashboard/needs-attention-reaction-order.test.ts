import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { buildNeedsAttention } from "@/lib/dashboard/needs-attention-model";
import { buildMissingRecordsAssistant } from "@/lib/dashboard/missing-records-assistant";
import type { DashboardTodo, DashboardTodoItem } from "@/lib/dashboard/todo-model";
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/app/(app)/dashboard/attention-actions", () => ({ dismissAttentionAction: vi.fn(), restoreAttentionAction: vi.fn() }));
vi.mock("next/link", () => ({
  default: (p: { href: string; children?: unknown }) => createElement("a", { href: p.href }, p.children as never),
  useLinkStatus: () => ({ pending: false }),
}));
const { NeedsAttentionPanel, moreCardsLabel, NEEDS_ATTENTION_COMPACT_COUNT } = await import(
  "@/app/(app)/dashboard/needs-attention-panel"
);
const todoItem = (over: Partial<DashboardTodoItem>): DashboardTodoItem => ({
  id: "t",
  kind: "treatment_memory",
  subject: { kind: "client", id: "r1", label: "Reaction Client" },
  reason: "Reaction recorded",
  detail: null,
  action: { label: "Open", href: "/clients/r1" },
  priority: 1,
  occurredAt: "2026-01-01T00:00:00Z",
  tone: "normal",
  ...over,
});
function build(opts: { docClients: number; prepClients?: number; studio?: boolean }) {
  const sessions = Array.from({ length: opts.docClients }, (_, i) => ({
    sessionId: `s${i}`,
    clientId: `d${i}`,
    clientName: `Doc Client ${i}`,
    startedAt: `2026-10-${String(10 + i).padStart(2, "0")}T15:00:00.000Z`,
    hasTreatmentArea: true,
    aftercareMarked: false,
    probeLotMissing: false,
  }));
  const assistant = buildMissingRecordsAssistant({ unchartedAppointments: [], incompleteIntakes: [], sessions });
  const prep = Array.from({ length: opts.prepClients ?? 0 }, (_, i) => ({
    clientId: `p${i}`,
    clientName: `Prep Client ${i}`,
    submittedAt: `2026-10-${String(1 + i).padStart(2, "0")}T00:00:00Z`,
  }));
  const items: DashboardTodoItem[] = [todoItem({})];
  if (opts.studio) {
    items.push(
      todoItem({
        id: "studio1",
        kind: "no_services",
        subject: { kind: "studio", id: "studio", label: "Booking" },
        reason: "No services",
      }),
    );
  }
  const todo: DashboardTodo = { items, hasItems: true, moreCount: 0 };
  return buildNeedsAttention({
    assistant,
    intakesAwaitingReview: prep,
    todo,
    upcomingVisitClientIds: new Set(prep.map((p) => p.clientId)),
  });
}
describe("reaction/watch cards sort ahead of documentation-tier cards", () => {
  it("a reaction-only client that is OLDER than seven documentation clients still sorts before them", () => {
    const out = build({ docClients: 7 });
    expect(out.clients.length).toBe(8);
    expect(out.clients[0].clientId).toBe("r1");
    expect(out.clients[0].items.map((i) => i.kind)).toEqual(["treatment_memory"]);
    expect(out.clients.slice(1).every((c) => c.clientId.startsWith("d"))).toBe(true);
  });
  it("before-visit cards still come first", () => {
    const out = build({ docClients: 2, prepClients: 2 });
    expect(out.clients.slice(0, 2).every((c) => c.tier === "preparation")).toBe(true);
    expect(out.clients[2].clientId).toBe("r1");
  });
});
const cards = (html: string) => [...html.matchAll(/data-attention-client="([^"]*)"/g)].map((m) => m[1]);
const panel = (opts: Parameters<typeof build>[0]) => renderToStaticMarkup(createElement(NeedsAttentionPanel, { needs: build(opts) }));

describe("the few that matter most, and one press for the rest", () => {
  it("shows four clients, the reaction first, and says how many wait", () => {
    const html = panel({ docClients: 7 });
    expect(cards(html)).toEqual(["r1", "d6", "d5", "d4"]);
    expect(html).toContain("Show 4 more clients<");
  });
  it("a reaction or watch item never waits behind the press, however many clients come before it", () => {
    const html = panel({ docClients: 1, prepClients: 7 });
    expect(cards(html)).toHaveLength(NEEDS_ATTENTION_COMPACT_COUNT + 1);
    expect(cards(html).at(-1)).toBe("r1");
    expect(html).toContain("Show 4 more clients, 3 before a visit");
  });
  it("what the studio has to do is always shown", () => {
    const html = panel({ docClients: 9, studio: true });
    expect(html).toContain("data-attention-studio");
    expect(html).toContain("Show 6 more clients");
  });
  it("offers no press when nothing waits", () => {
    expect(panel({ docClients: 3 })).not.toContain("needs-attention-toggle");
  });
  it("label wording", () => {
    expect(moreCardsLabel(1, 0)).toBe("Show 1 more client");
    expect(moreCardsLabel(5, 2)).toBe("Show 5 more clients, 2 before a visit");
  });
});
