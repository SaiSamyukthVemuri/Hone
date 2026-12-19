import type { PracticeExpense } from "./expense";
import type { RecurringExpense } from "./recurring";
import type { RevenueBook } from "./revenue";

export type PracticeFinanceData = {
  readonly studio: {
    readonly name: string;
    readonly currency: string;
    readonly country: "CA" | "US";
    readonly timezone: string;
    readonly taxLabel: string;
    readonly practitionerCount: number;
  };
  readonly todayLocal: string;
  readonly expenses: readonly PracticeExpense[];
  readonly recurring: readonly RecurringExpense[];
  readonly revenue: RevenueBook;
  readonly months: readonly string[];
  readonly receiptReadingEnabled: boolean;
  readonly outstandingHref: string | null;
};
