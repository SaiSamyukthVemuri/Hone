import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildNeedsAttention } from "@/lib/dashboard/needs-attention-model";
import { buildMissingRecordsAssistant } from "@/lib/dashboard/missing-records-assistant";
import { buildDashboardTodo, type BuildDashboardTodoInput, type DashboardTodo } from "@/lib/dashboard/todo-model";

// Sam, 18 Dec 2026: every Needs attention item is one tap from the action it asks for, not from a page that holds it.
const NO_TODO: DashboardTodo = { items: [], hasItems: false, moreCount: 0 };

describe("Needs attention: each item opens its own action", () => {
  it("an unpaid visit offers Collect, which opens checkout for that appointment in place", () => {
    const out = buildNeedsAttention({
      assistant: buildMissingRecordsAssistant({ unchartedAppointments: [], incompleteIntakes: [], sessions: [] }),
      intakesAwaitingReview: [],
      todo: NO_TODO,
      unpaid: [{ appointmentId: "a1", clientId: "c1", clientName: "Client One", endsAt: "2026-12-10T15:00:00.000Z", balance: { kind: "owed", outstandingCents: 5000, currency: "CAD" } }],
    });
    const item = out.clients[0].items.find((i) => i.kind === "unpaid")!;
    expect(item.actionLabel).toBe("Collect");
    expect(item.checkoutAppointmentId).toBe("a1");
    expect(item.href).toBe("/calendar/a1");
  });

  it("an incomplete intake opens the client's intake, not the client profile", () => {
    const assistant = buildMissingRecordsAssistant({
      unchartedAppointments: [],
      incompleteIntakes: [{ clientId: "c2", clientName: "Client Two" }],
      sessions: [],
    } as Parameters<typeof buildMissingRecordsAssistant>[0]);
    const item = assistant.items.find((i) => i.type === "intake")!;
    expect(item.href).toBe("/clients/c2/intake");
    expect(item.actionLabel).toBe("Open intake");
  });

  it("the studio's intakes awaiting review open the client list filtered to them", () => {
    const input: BuildDashboardTodoInput = {
      assistant: { items: [], hasItems: false, totalFound: 0 },
      attention: { totalClients: 0, clients: [], scanCapped: false },
      supplies: [],
      metrics: { reviewedSessions: 0, incompleteRecords: 0, missingProbeLots: 0, aftercareNotMarked: 0, recordsMissingDetails: 0 },
      studio: { isOwner: true, intakesAwaitingReviewCount: 2, activeServicesCount: 1, paymentStatus: null },
      todayLocal: "2026-12-18",
    };
    const item = buildDashboardTodo(input).items.find((i) => i.id === "intake_review:studio")!;
    expect(item.action).toEqual({ href: "/clients?filter=intake_review", label: "Review intakes" });
  });

  it("the panel renders Collect as the checkout button, so one tap opens checkout", () => {
    const panel = readFileSync("app/(app)/dashboard/needs-attention-panel.tsx", "utf8");
    expect(panel).toMatch(/import \{ CheckoutButton \} from "@\/components\/checkout-button";/);
    expect(panel).toMatch(/item\.checkoutAppointmentId\s*\?\s*\(?\s*<CheckoutButton[^>]*appointmentId=\{item\.checkoutAppointmentId\}[^>]*status="completed"/);
  });
});
