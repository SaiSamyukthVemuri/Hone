import { datesDue, parseFrequency, type Schedule } from "@/lib/vendor/freshbos/schedule";

import { realDate, type ExpenseDraft } from "./expense";

export function recurringDatesValid(incurredOn: string, first: string, last: string | null): boolean {
  return first === incurredOn && (last === null || (typeof last === "string" && realDate(last) && last >= first));
}

export const RECURRING_FREQUENCIES = [
  { code: "w", label: "Every week" },
  { code: "2w", label: "Every 2 weeks" },
  { code: "m", label: "Every month" },
  { code: "3m", label: "Every 3 months" },
  { code: "y", label: "Every year" },
] as const;

export type RecurringExpense = {
  readonly id: string;
  readonly studioId: string;
  readonly frequency: string;
  readonly nextDate: string | null;
  readonly anchorDay: number | null;
  readonly endDate: string | null;
  readonly firstReceiptId?: string | null;
  readonly occurrences: number;
  readonly paused: boolean;
  readonly template: Omit<ExpenseDraft, "incurredOn" | "receiptId" | "receiptSha256" | "recurringTemplateId">;
};

export type DueRecurringExpense = {
  readonly templateId: string;
  readonly claimKey: string;
  readonly draft: ExpenseDraft;
};

export type RecurringPlan = {
  readonly due: readonly DueRecurringExpense[];
  readonly nextDate: string | null;
  readonly occurrences: number;
  readonly finished: boolean;
};

export function recurringFrequencyValid(code: string): boolean {
  return parseFrequency(code) !== null;
}

// Constraint: unique (studio, template, date) in the database is the run claim; this is pure.
export function planRecurring(t: RecurringExpense, todayLocal: string, maxCatchUp = 24): RecurringPlan {
  if (t.paused || !parseFrequency(t.frequency)) {
    return { due: [], nextDate: t.nextDate, occurrences: t.occurrences, finished: false };
  }
  const schedule: Schedule = {
    nextDate: t.nextDate,
    frequency: t.frequency,
    anchorDay: t.anchorDay,
    occurrences: t.occurrences,
    totalOccurrences: 0,
    endDate: t.endDate,
  };
  const { dates, next, finished } = datesDue(schedule, todayLocal, maxCatchUp);
  return {
    due: dates.map((date, index) => ({
      templateId: t.id,
      claimKey: `${t.id}:${date}`,
      draft: { ...t.template, incurredOn: date, receiptId: t.occurrences === 0 && index === 0 ? t.firstReceiptId ?? null : null, receiptSha256: null, recurringTemplateId: t.id },
    })),
    nextDate: next,
    occurrences: t.occurrences + dates.length,
    finished,
  };
}

export function hasUnpostedExpenses(templates: readonly RecurringExpense[], through: string, postingCurrency?: string): boolean {
  // Constraint: Foreign schedules must reach currency reconciliation. Exports omit this filter and stay blocked.
  return templates.some((t) => (!postingCurrency || t.template.currency.toUpperCase() === postingCurrency.toUpperCase()) && !t.paused && !!t.nextDate && t.nextDate <= through &&
    (!t.endDate || t.nextDate <= t.endDate));
}

export async function finishNewSchedule(
  id: string, today: string,
  postBatch: () => Promise<unknown>,
  read: () => Promise<RecurringExpense[] | null>,
): Promise<RecurringExpense | null> {
  let previous = 0;
  for (let batch = 0; batch < 3; batch++) {
    await postBatch();
    const current = (await read())?.find((t) => t.id === id);
    if (!current) return null;
    if (!hasUnpostedExpenses([current], today)) return current;
    if (current.occurrences <= previous) return null;
    previous = current.occurrences;
  }
  return null;
}
