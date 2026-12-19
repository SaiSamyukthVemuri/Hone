import type { ExpenseFormInput, PracticeExpense } from "@/lib/practice-finance/expense";
import type { ReceiptFields } from "@/lib/vendor/freshbos/receipt-normalize";
import type { RecurringExpense } from "@/lib/practice-finance/recurring";

export type SaveExpenseResult =
  | { ok: true; expense: PracticeExpense }
  | { ok: false; errors?: Partial<Record<keyof ExpenseFormInput, string>>; message?: string };

export type UploadReceiptResult =
  | { ok: true; receiptId: string; sha256: string; read: { status: "read"; fields: ReceiptFields } | { status: "off" } | { status: "failed" }; previewUrl: string | null }
  | { ok: false; message: string };

export type SaveRecurringInput = { frequency: string; firstDate: string; endDate: string | null; form: ExpenseFormInput };

export interface PracticeFinanceApi {
  saveExpense(input: { id?: string; clientRequestId: string; form: ExpenseFormInput }): Promise<SaveExpenseResult>;
  voidExpense(id: string): Promise<{ ok: boolean }>;
  uploadReceipt(file: File): Promise<UploadReceiptResult>;
  saveRecurring(input: SaveRecurringInput): Promise<{ ok: true; recurring: RecurringExpense; created: PracticeExpense[] } | { ok: false; message: string }>;
  exportForAccountant(range: { from: string; to: string }): Promise<{ ok: boolean; message?: string }>;
  importExpenses(forms: ExpenseFormInput[]): Promise<{ ok: true; created: PracticeExpense[] } | { ok: false; message: string }>;
}
