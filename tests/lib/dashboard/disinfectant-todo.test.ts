import { describe, expect, it } from "vitest";
import { buildDashboardTodo, type BuildDashboardTodoInput } from "@/lib/dashboard/todo-model";
import { computeDisinfectantNotices } from "@/lib/notifications/disinfectant-alerts";
import { applyDismissals, studioIdentity, resolvedStudioDismissalKeys } from "@/lib/dashboard/needs-attention-visibility";
import type { StoredDismissal } from "@/lib/dashboard/attention-dismissal";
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
  it("names the stage in Hone's exact words, most urgent first, and links each record", () => {
    const items = todo([row("m", "2026-07-14"), row("t", "2026-07-13"), row("o", "2026-07-10"), row("later", "2026-07-15")]);
    expect(items.map((i) => [i.id, i.tone, i.status, i.reason])).toEqual([
      ["disinfectant_due:o", "urgent", { label: "Overdue", tone: "danger" }, "Disinfectant replacement overdue by 3 days."],
      ["disinfectant_due:t", "normal", { label: "Due today", tone: "warning" }, "Disinfectant replacement due today."],
      ["disinfectant_due:m", "normal", { label: "Due tomorrow", tone: "info" }, "Disinfectant replacement due tomorrow."],
    ]);
    expect(items[0].action.href).toBe("/records?section=disinfectants&record=o#disinfectant-o");
    expect(items[0].subject.label).toBe("Jar o");
    expect(items[0].subject.kind).not.toBe("client");
  });
  it("dismissing one stage hides only that stage: each later one is shown again, then stays dismissed once dismissed", () => {
    const batch = [row("r", "2026-07-13"), row("other", "2026-07-13")];
    const shown = (today: string, dismissals: StoredDismissal[]) => {
      const needs = buildNeedsAttention({ assistant: base.assistant, intakesAwaitingReview: [], todo: buildDashboardTodo({ ...base, todayLocal: today, disinfectants: computeDisinfectantNotices(batch, today) }) });
      expect(resolvedStudioDismissalKeys(needs, dismissals), "an open batch keeps its dismissal record").toEqual([]);
      return applyDismissals(needs, dismissals, new Set()).shown.studioItems.map((i) => i.id);
    };
    const dismissAt = (today: string): StoredDismissal => studioIdentity(todo([batch[0]], today)[0])!;
    const both = ["disinfectant_due:other", "disinfectant_due:r"];
    const warned = [dismissAt("2026-07-12")];
    expect(shown("2026-07-12", warned)).toEqual(["disinfectant_due:other"]);
    expect(shown("2026-07-13", warned)).toEqual(both);
    expect(shown("2026-07-14", warned)).toEqual(both);
    const dueDay = [dismissAt("2026-07-13")];
    expect(shown("2026-07-13", dueDay)).toEqual(["disinfectant_due:other"]);
    expect(shown("2026-07-14", dueDay)).toEqual(both);
    const late = [dismissAt("2026-07-14")];
    expect(shown("2026-07-14", late)).toEqual(["disinfectant_due:other"]);
    expect(shown("2026-07-20", late), "an overdue notice already dismissed does not return every day").toEqual(["disinfectant_due:other"]);
  });
  it("moving the replace-by date starts the stages again", () => {
    const first = studioIdentity(todo([row("r", "2026-07-14")])[0])!;
    const moved = studioIdentity(todo([row("r", "2026-07-20")], "2026-07-19")[0])!;
    expect(moved.itemKey).toBe(first.itemKey);
    expect(moved.instanceToken).not.toBe(first.instanceToken);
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
