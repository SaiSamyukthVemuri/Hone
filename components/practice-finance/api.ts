import type { BudgetPlan } from "@/lib/practice-finance/budgets";
import type { CategorySet } from "@/lib/practice-finance/categories";
import type { ImportBatch } from "@/lib/practice-finance/data";
import type { ExpenseFormInput, FeeOverlap, PracticeExpense } from "@/lib/practice-finance/expense";
import type { ExternalIncome, ExternalIncomeInput } from "@/lib/practice-finance/income";
import type { RecurringExpense } from "@/lib/practice-finance/recurring";
import type { StripeFeeBook } from "@/lib/practice-finance/stripe-fees";
import type { ReceiptFields } from "@/lib/vendor/freshbos/receipt-normalize";

// Constraint: Separate request keys prevent an older server from inserting an edit as new income.
export type SaveIncomeInput = { form: ExternalIncomeInput } & (
  | { clientRequestId: string; correction?: never }
  | { correction: { original: ExternalIncome; requestId: string }; clientRequestId?: never }
);

export type SaveExpenseResult =
  | { ok: true; expense: PracticeExpense }
  | { ok: false; errors?: Partial<Record<keyof ExpenseFormInput, string>>; lineErrors?: string[]; message?: string };

type SavedReceipt = {
  ok: true;
  receiptId: string;
  sha256: string;
  read: { status: "read"; fields: ReceiptFields } | { status: "off" } | { status: "failed" };
};
type UploadFailure = { ok: false; message: string };
export type UploadReceiptResult = SavedReceipt | UploadFailure;
export type UploadReceiptWithPreview = (SavedReceipt & { previewFile: File | null }) | UploadFailure;

export type SaveRecurringInput = { clientRequestId: string; frequency: string; firstDate: string; endDate: string | null; form: ExpenseFormInput };

export type ImportInput = { clientRequestId: string; source: string; expenses: ExpenseFormInput[]; income: ExternalIncomeInput[] };

export type FeesResult = { ok: true; fees: StripeFeeBook; message?: string } | { ok: false; message: string };

export type Done = { ok: true } | { ok: false; message: string };

type ImportInputs = Parameters<typeof import("@/lib/practice-finance/notion-import").planImport>[0];
export interface PracticeFinanceApi {
  importHistory(start: string, end: string): Promise<{ expenses: ImportInputs["existingExpenses"]; income: ImportInputs["existingIncome"] } | null>;
  saveExpense(input: { id?: string; clientRequestId: string; form: ExpenseFormInput }): Promise<SaveExpenseResult>;
  voidExpense(id: string): Promise<{ ok: boolean }>;
  uploadReceipt(file: File): Promise<UploadReceiptWithPreview>;
  discardReceipt(id: string): Promise<Done>;
  saveRecurring(input: SaveRecurringInput): Promise<{ ok: true; recurring: RecurringExpense; created: PracticeExpense[] } | { ok: false; saved?: true; message: string }>;
  exportForAccountant(range: { from: string; to: string }): Promise<{ ok: boolean; message?: string }>;
  reconcileCurrency(input: { kind: "expense" | "income" | "recurring"; id: string; amount: string }): Promise<{ ok: true; expense?: PracticeExpense; income?: ExternalIncome } | { ok: false; message: string }>;
  bulkCategorize(ids: string[], categoryKey: string): Promise<{ ok: true; updated: PracticeExpense[] } | { ok: false; message: string }>;
  saveCategories(set: CategorySet): Promise<{ ok: true; set: CategorySet } | { ok: false; message: string }>;
  saveBudgets(plan: BudgetPlan): Promise<Done>;
  saveIncome(input: SaveIncomeInput): Promise<{ ok: true; income: ExternalIncome } | { ok: false; errors?: Partial<Record<keyof ExternalIncomeInput, string>>; message?: string }>;
  voidIncome(id: string): Promise<Done>;
  importBatch(input: ImportInput): Promise<{ ok: true; batch: ImportBatch; expenses: PracticeExpense[]; income: ExternalIncome[] } | { ok: false; message: string }>;
  reverseBatch(batchId: string): Promise<Done>;
  setStripeFeesFrom(from: string | null): Promise<FeesResult>;
  checkStripeFees(): Promise<FeesResult>;
  answerFeeOverlap(ids: string[], answer: FeeOverlap): Promise<{ ok: true; updated: PracticeExpense[] } | { ok: false; message: string }>;
}
