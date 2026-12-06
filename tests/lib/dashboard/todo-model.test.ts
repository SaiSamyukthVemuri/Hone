import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  buildDashboardTodo,
  compareTodoItems,
  TODO_PRIORITY,
  type BuildDashboardTodoInput,
  type DashboardTodoItem,
} from "@/lib/dashboard/todo-model";
import type { MissingRecordsAssistant } from "@/lib/dashboard/missing-records-assistant";
import type { ClientsNeedingAttention } from "@/lib/dashboard/clients-needing-attention";
import type { ProcedureActionMetrics } from "@/lib/dashboard/practice-metrics";
import { COMPOSED_DASHBOARD } from "../../app/dashboard/helpers/composed-dashboard";
const TODAY = "2026-08-09";
function assistant(
  items: MissingRecordsAssistant["items"],
): MissingRecordsAssistant {
  return { items, hasItems: items.length > 0, totalFound: items.length };
}
function attention(
  clients: ClientsNeedingAttention["clients"],
): ClientsNeedingAttention {
  return { totalClients: clients.length, clients, scanCapped: false };
}
const NO_METRICS: ProcedureActionMetrics = {
  reviewedSessions: 0,
  incompleteRecords: 0,
  missingProbeLots: 0,
  aftercareNotMarked: 0,
  recordsMissingDetails: 0,
};
const PAYMENTS_DONE = {
  hasAccount: true,
  onboardingCompleted: true,
  payoutsEnabled: true,
};
const PAYMENTS_NONE = {
  hasAccount: false,
  onboardingCompleted: false,
  payoutsEnabled: false,
};
const NO_STUDIO: BuildDashboardTodoInput["studio"] = {
  isOwner: true,
  intakesAwaitingReviewCount: 0,
  activeServicesCount: 3,
  paymentStatus: PAYMENTS_DONE,
};
function input(
  over: Partial<BuildDashboardTodoInput> = {},
): BuildDashboardTodoInput {
  return {
    assistant: assistant([]),
    attention: attention([]),
    supplies: [],
    metrics: NO_METRICS,
    studio: NO_STUDIO,
    todayLocal: TODAY,
    ...over,
  };
}
const build = (over: Partial<BuildDashboardTodoInput> = {}) =>
  buildDashboardTodo(input(over));
const studio = (over: Partial<BuildDashboardTodoInput["studio"]>) => ({
  studio: { ...NO_STUDIO, ...over },
});
const supply = (id: string, expiry_date: string | null) => ({
  id,
  item_description: "Probes",
  manufacturer_name: "Acme",
  expiry_date,
});
function aftercareItem(clientId: string, clientName: string, sessionId: string) {
  return {
    id: `aftercare:${sessionId}`,
    type: "aftercare" as const,
    priority: 2 as const,
    clientId,
    clientName,
    reason: "Aftercare/risks not marked on the recorded session.",
    date: "2026-08-05T10:00:00.000Z",
    href: `/clients/${clientId}/sessions/${sessionId}`,
    actionLabel: "Review session" as const,
    chip: "Aftercare not marked",
  };
}
function probeLotItem(clientId: string, clientName: string, sessionId: string) {
  return {
    ...aftercareItem(clientId, clientName, sessionId),
    id: `probe_lot:${sessionId}`,
    type: "probe_lot" as const,
    priority: 3 as const,
    chip: "Probe lot missing",
  };
}
function attentionClient(
  clientId: string,
  clientName: string,
  over: Partial<ClientsNeedingAttention["clients"][number]> = {},
) {
  return {
    clientId,
    clientName,
    attentionDate: "2026-08-04T09:00:00.000Z",
    hasWatch: false,
    hasPlan: false,
    notableReactionLabel: null,
    latestToleranceRating: null,
    previewLine: "",
    ...over,
  };
}
const kinds = (built: { items: DashboardTodoItem[] }) =>
  built.items.map((i) => i.kind).sort();
describe("To-do model — one list from all four source domains", () => {
  it("keeps each source as one row: who / why / what-next, at a real route", () => {
    const built = build({
      assistant: assistant([aftercareItem("c1", "Maya", "s1")]),
      attention: attention([attentionClient("c2", "Dana", { hasWatch: true })]),
      supplies: [supply("sup1", "2026-07-01")],
      metrics: { ...NO_METRICS, recordsMissingDetails: 1, reviewedSessions: 5 },
      ...studio({
        intakesAwaitingReviewCount: 2,
        activeServicesCount: 0,
        paymentStatus: PAYMENTS_NONE,
      }),
    });
    expect(kinds(built)).toEqual([
      "aftercare",
      "intake_review",
      "no_services",
      "payment_setup",
      "records_details",
      "supply_expiry",
      "treatment_memory",
    ]);
    expect(built.hasItems).toBe(true);
    for (const item of built.items) {
      expect(item.subject.label, `${item.id} has no subject`).toBeTruthy();
      expect(item.reason, `${item.id} has no reason`).toBeTruthy();
      expect(item.action.label, `${item.id} has no action label`).toBeTruthy();
      expect(item.action.href, `${item.id}`).toMatch(/^\/[a-z]/);
      expect(item.action.href).not.toMatch(/^#|undefined|null/);
    }
  });
  it.each([
    ["nothing unresolved", input()],
    [
      "only aftercare COUNTS",
      input({
        metrics: {
          reviewedSessions: 40,
          incompleteRecords: 9,
          missingProbeLots: 7,
          aftercareNotMarked: 5,
          recordsMissingDetails: 0,
        },
      }),
    ],
    [
      "a P1 plan-only client",
      input({ attention: attention([attentionClient("c1", "Maya", { hasPlan: true })]) }),
    ],
    ["a supply with no expiry", input({ supplies: [supply("s", null)] })],
    [
      "owner-only setup gaps seen by a non-owner",
      input({
        studio: {
          isOwner: false,
          intakesAwaitingReviewCount: 0,
          activeServicesCount: 0,
          paymentStatus: PAYMENTS_NONE,
        },
      }),
    ],
  ])("%s produces no items at all", (_label, given) => {
    const built = buildDashboardTodo(given);
    expect(built.items).toEqual([]);
    expect(built.hasItems).toBe(false);
  });
});
describe("To-do model — deterministic ordering", () => {
  it("orders by the documented priority tiers", () => {
    const tiers = (
      [
        "intake_review",
        "charting",
        "aftercare",
        "probe_lot",
        "intake_incomplete",
        "treatment_memory",
        "payment_setup",
      ] as const
    ).map((k) => TODO_PRIORITY[k]);
    for (let i = 1; i < tiers.length; i++) {
      expect(tiers[i - 1]).toBeLessThan(tiers[i]);
    }
  });
  it("studio blockers and expired stock outrank record gaps; expiring-soon does not", () => {
    expect(
      build({
        assistant: assistant([aftercareItem("c1", "Maya", "s1")]),
        ...studio({ intakesAwaitingReviewCount: 1 }),
      }).items[0].kind,
    ).toBe("intake_review");
    const ids = build({
      assistant: assistant([aftercareItem("c1", "Maya", "s1")]),
      supplies: [supply("expired", "2026-07-01"), supply("soon", "2026-08-20")],
    }).items.map((i) => i.id);
    expect(ids).toEqual([
      "supply_expiry:expired",
      "aftercare:c1",
      "supply_expiry:soon",
    ]);
  });
  it("ties break newest-first, then by id — a TOTAL, stable order", () => {
    const mk = (id: string, occurredAt: string | null): DashboardTodoItem => ({
      id,
      kind: "aftercare",
      subject: { kind: "client", id, label: id },
      reason: "r",
      detail: null,
      action: { href: "/x", label: "Go" },
      priority: 21,
      occurredAt,
      tone: "normal",
    });
    const older = mk("aftercare:a", "2026-01-01T00:00:00.000Z");
    const newer = mk("aftercare:b", "2026-06-01T00:00:00.000Z");
    expect(compareTodoItems(newer, older)).toBeLessThan(0);
    const sameA = mk("aftercare:a", "2026-06-01T00:00:00.000Z");
    const sameB = mk("aftercare:b", "2026-06-01T00:00:00.000Z");
    expect(compareTodoItems(sameA, sameB)).toBeLessThan(0);
    expect(compareTodoItems(sameB, sameA)).toBeGreaterThan(0);
    expect(compareTodoItems(sameA, sameA)).toBe(0);
    expect(compareTodoItems(mk("aftercare:c", null), older)).toBeGreaterThan(0);
    const given = input({
      assistant: assistant([
        aftercareItem("c1", "Maya", "s1"),
        probeLotItem("c2", "Dana", "s2"),
      ]),
      attention: attention([attentionClient("c3", "Ari", { hasWatch: true })]),
    });
    expect(buildDashboardTodo(given).items.map((i) => i.id)).toEqual(
      buildDashboardTodo(given).items.map((i) => i.id),
    );
  });
});
describe("To-do model — deduplication is on DOMAIN IDENTITY", () => {
  it("PINNED: one aftercare row per client; same text for two clients is two rows", () => {
    const built = build({
      assistant: assistant([
        aftercareItem("c1", "Maya", "s1"),
        aftercareItem("c1", "Maya", "s2"),
        aftercareItem("c2", "Maya", "s3"),
      ]),
      metrics: { ...NO_METRICS, aftercareNotMarked: 4, reviewedSessions: 40 },
    });
    expect(built.items.map((i) => i.id).sort()).toEqual(["aftercare:c1", "aftercare:c2"]);
  });
  it("distinct items for ONE client stay distinct, including both intake states", () => {
    expect(
      kinds(
        build({
          assistant: assistant([
            aftercareItem("c1", "Maya", "s1"),
            probeLotItem("c1", "Maya", "s1"),
          ]),
        }),
      ),
    ).toEqual(["aftercare", "probe_lot"]);
    const intake = {
      ...aftercareItem("c1", "Dana", "s1"),
      id: "intake:c1",
      type: "intake" as const,
      priority: 4 as const,
      reason: "Intake started but not submitted.",
      date: null,
      href: "/clients/c1",
      actionLabel: "Open client" as const,
      chip: "Intake incomplete",
    };
    expect(
      kinds(
        build({
          assistant: assistant([intake]),
          ...studio({ intakesAwaitingReviewCount: 1 }),
        }),
      ),
    ).toEqual(["intake_incomplete", "intake_review"]);
  });
  it.each([
    ["P3 watch + plan keeps the row for the WATCH", { hasWatch: true }, "Watch note"],
    [
      "P4 reaction + plan keeps the row for the REACTION",
      { notableReactionLabel: "Blistering" },
      "Blistering",
    ],
  ])("%s, and never names the plan", (_label, over, named) => {
    const built = build({
      attention: attention([attentionClient("c1", "Maya", { hasPlan: true, ...over })]),
    });
    expect(built.items).toHaveLength(1);
    expect(built.items[0].kind).toBe("treatment_memory");
    expect(built.items[0].reason).toContain(named);
    expect(built.items[0].reason).not.toContain("Plan for next visit");
  });
  it("subject, href and id all stay bound to the same client", () => {
    const built = build({
      assistant: assistant([
        aftercareItem("client-a", "Ana", "sess-a"),
        {
          ...aftercareItem("client-b", "Ben", "sess-b"),
          id: "charting:appt-b",
          type: "charting" as const,
          priority: 1 as const,
          chip: "Charting needed",
          href: "/clients/client-b/sessions/new?appointment_id=appt-b",
          actionLabel: "Chart appointment" as const,
        },
      ]),
      attention: attention([attentionClient("client-c", "Cara", { hasWatch: true })]),
    });
    for (const item of built.items) {
      expect(item.id).toContain(item.subject.id);
      if (item.subject.kind === "client") {
        expect(
          item.action.href,
          `${item.id} links to a different client`,
        ).toContain(item.subject.id);
      }
    }
    const byClient = new Map(built.items.map((i) => [i.subject.id, i]));
    expect(byClient.get("client-a")!.subject.label).toBe("Ana");
    expect(byClient.get("client-b")!.subject.label).toBe("Ben");
    expect(byClient.get("client-c")!.subject.label).toBe("Cara");
  });
});
describe("To-do model — completed work disappears", () => {
  it.each([
    [
      "the assistant's gap is filled",
      input({ assistant: assistant([aftercareItem("c1", "Maya", "s1")]) }),
      input(),
    ],
    [
      "the intake queue is cleared",
      input(studio({ intakesAwaitingReviewCount: 3 })),
      input(studio({ intakesAwaitingReviewCount: 0 })),
    ],
    [
      "a service is added",
      input(studio({ activeServicesCount: 0 })),
      input(studio({ activeServicesCount: 1 })),
    ],
    [
      "the record details are filled in",
      input({ metrics: { ...NO_METRICS, recordsMissingDetails: 2, reviewedSessions: 9 } }),
      input(),
    ],
    [
      "the expiring supply is replaced",
      input({ supplies: [supply("s", "2026-07-01")] }),
      input({ supplies: [supply("s", "2027-07-01")] }),
    ],
  ])("%s → the row is gone", (_label, unresolved, resolved) => {
    expect(buildDashboardTodo(unresolved).items.length).toBeGreaterThan(0);
    expect(buildDashboardTodo(resolved).items).toHaveLength(0);
  });
});
describe("To-do model — existing actions are preserved, none are dead", () => {
  it("the assistant's deep links survive verbatim", () => {
    const deep = "/clients/c1/sessions/new?appointment_id=appt-1";
    const built = build({
      assistant: assistant([
        {
          ...aftercareItem("c1", "Maya", "s1"),
          id: "charting:appt-1",
          type: "charting" as const,
          priority: 1 as const,
          reason: "Completed appointment, charting needed.",
          href: deep,
          actionLabel: "Chart appointment" as const,
          chip: "Charting needed",
        },
      ]),
    });
    expect(built.items[0].action).toEqual({
      href: deep,
      label: "Chart appointment",
    });
  });
  it.each([
    ["intake_review", "/clients", { intakesAwaitingReviewCount: 1 }],
    ["no_services", "/settings/services", { activeServicesCount: 0 }],
  ])("%s keeps its route", (kind, href, over) => {
    const item = build(studio(over)).items.find((i) => i.kind === kind)!;
    expect(item.action.href).toBe(href);
  });
  const payment = (over: Partial<typeof PAYMENTS_DONE>) =>
    build(studio({ paymentStatus: { ...PAYMENTS_DONE, ...over } })).items.filter(
      (i) => i.kind === "payment_setup",
    );
  it.each([
    [{ hasAccount: false }, "Stripe not connected yet"],
    [{ onboardingCompleted: false }, "Stripe setup not finished"],
    [{ payoutsEnabled: false }, "Payout setup needs attention"],
    [PAYMENTS_NONE, "Stripe not connected yet"],
  ])("the payment nudge for %j is ONE row reading %s", (over, reason) => {
    const rows = payment(over);
    expect(rows).toHaveLength(1);
    expect(rows[0].reason).toBe(reason);
  });
});
describe("To-do model — no I/O, no N+1", () => {
  const SRC = readFileSync(
    join(process.cwd(), "lib/dashboard/todo-model.ts"),
    "utf8",
  );
  it("the normalizer is synchronous and pure — it cannot query", () => {
    expect(build()).not.toBeInstanceOf(Promise);
    expect(SRC).not.toMatch(/\bawait\b/);
    expect(SRC).not.toMatch(/\basync\b/);
    expect(SRC).not.toMatch(/createClient|supabase|\.from\(/);
    expect(SRC).not.toMatch(/new Date\(|Date\.now\(/);
  });
  it("the page gained NO loader for the unified list", () => {
    const page = COMPOSED_DASHBOARD;
    expect(page.match(/buildDashboardTodo\(/g) ?? []).toHaveLength(1);
    expect(page).not.toMatch(/await buildDashboardTodo/);
    for (const re of [
      /getMissingRecordsAssistant\(/g,
      /getExpiringSterileItems\(/g,
      /getPracticeDashboardMetrics\(/g,
    ]) {
      expect(page.match(re) ?? []).toHaveLength(1);
    }
  });
});
