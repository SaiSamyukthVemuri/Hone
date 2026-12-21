import { describe, expect, it } from "vitest";
import { buildDashboardTodo, type BuildDashboardTodoInput } from "@/lib/dashboard/todo-model";
import { computeDisinfectantNotices } from "@/lib/notifications/disinfectant-alerts";
import { studioIdentity, resolvedStudioDismissalKeys } from "@/lib/dashboard/needs-attention-visibility";
import { buildNeedsAttention } from "@/lib/dashboard/needs-attention-model";

const base: BuildDashboardTodoInput = {
  assistant: { items: [], hasItems: false, totalFound: 0 },
  supplies: [],
  metrics: { reviewedSessions: 0, incompleteRecords: 0, missingProbeLots: 0, aftercareNotMarked: 0, recordsMissingDetails: 0 },
  studio: { isOwner: true, intakesAwaitingReviewCount: 0, activeServicesCount: 3, paymentStatus: { hasAccount: true, onboardingCompleted: true, payoutsEnabled: true } },
  todayLocal: "2026-07-13",
};
const row = (id: string, due: string, discarded: string | null = null) => ({ id, disinfectant_name: `Jar ${id}`, discard_due_date: due, date_discarded: discarded });
const todo = (rows: ReturnType<typeof row>[], today = "2026-07-13") =>
  buildDashboardTodo({ ...base, todayLocal: today, disinfectants: computeDisinfectantNotices(rows, today) }).items.filter((i) => i.kind === "disinfectant_due");

describe("HON-304: the dashboard shows each disinfectant notice once, linked to its record", () => {
  it("due today is a normal-tone studio item; overdue is urgent with days overdue", () => {
    const items = todo([row("t", "2026-07-13"), row("o", "2026-07-10")]);
    expect(items.map((i) => [i.id, i.tone, i.reason])).toEqual([
      ["disinfectant_due:o", "urgent", "3 days overdue"],
      ["disinfectant_due:t", "normal", "Replacement due today"],
    ]);
    expect(items[0].action.href).toBe("/records?section=disinfectants&record=o#disinfectant-o");
    expect(items[0].subject.label).toBe("Jar o");
    expect(items[0].subject.kind).not.toBe("client");
  });
  it("crossing midnight keeps one item id; a dismissal of due-today does not hide the overdue notice", () => {
    const [today] = todo([row("r", "2026-07-13")], "2026-07-13");
    const [tomorrow] = todo([row("r", "2026-07-13")], "2026-07-14");
    expect(tomorrow.id).toBe(today.id);
    expect(studioIdentity(tomorrow)!.instanceToken).not.toBe(studioIdentity(today)!.instanceToken);
  });
  it("replacement or disposal removes the item, and a resolved dismissal is cleared", () => {
    expect(todo([row("r", "2026-07-10", "2026-07-12")])).toEqual([]);
    const needs = buildNeedsAttention({
      assistant: base.assistant,
      intakesAwaitingReview: [],
      todo: buildDashboardTodo({ ...base, disinfectants: [] }),
    });
    expect(resolvedStudioDismissalKeys(needs, [{ itemKey: "disinfectant_due:r", instanceToken: "overdue-2026-07-10" }])).toEqual(["disinfectant_due:r"]);
    expect(resolvedStudioDismissalKeys(needs, [{ itemKey: "disinfectant_due:r", instanceToken: "overdue-2026-07-10" }], { disinfectantsMayBeCapped: true })).toEqual([]);
  });
  it("no notices, no item", () => {
    expect(buildDashboardTodo(base).items).toEqual([]);
  });
});
