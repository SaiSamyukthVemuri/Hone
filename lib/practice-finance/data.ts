import type { BudgetPlan } from "./budgets";
import type { CategorySet } from "./categories";
import type { PracticeExpense } from "./expense";
import type { ExternalIncome } from "./income";
import type { OlderBooks } from "./older-books";
import type { ActivityBook } from "./profitability";
import type { RecurringExpense } from "./recurring";
import type { RevenueBook } from "./revenue";
import type { StripeFeeBook } from "./stripe-fees";

export type InboxReceipt = { readonly id: string; readonly uploadedAt: string; readonly contentType: string; readonly byteSize: number };

export type ImportBatch = { readonly id: string; readonly createdAt: string; readonly source: string; readonly expenseCount: number; readonly incomeCount: number; readonly reversedAt: string | null };

export type PracticeFinanceData = {
  readonly studio: {
    readonly name: string;
    readonly currency: string;
    readonly country: "CA" | "US";
    readonly timezone: string;
    readonly taxLabel: string;
    readonly taxRegistered?: boolean | null;
    readonly taxPeriods?: readonly import("./expense").RegistrationPeriod[];
    readonly practitionerCount: number;
  };
  readonly todayLocal: string;
  readonly expenses: readonly PracticeExpense[];
  readonly recurring: readonly RecurringExpense[];
  readonly revenue: RevenueBook;
  readonly months: readonly string[];
  // Constraint: these months are not in revenue yet; older brings them, and it never rejects.
  readonly loadingMonths?: readonly string[];
  readonly older?: Promise<OlderBooks>;
  readonly receiptReadingEnabled: boolean;
  readonly outstandingHref: string | null;
  readonly categories: CategorySet;
  readonly income: readonly ExternalIncome[];
  readonly budgets: BudgetPlan;
  readonly activity: ActivityBook;
  readonly honeRevenueFrom: string | null;
  readonly inbox: readonly InboxReceipt[];
  readonly importBatches: readonly ImportBatch[];
  // Constraint: null while Stripe's own fees are switched off, and Books then reads exactly as before.
  readonly stripeFees?: StripeFeeBook | null;
};
