"use client";

import type { PracticeFinanceApi } from "@/components/practice-finance/api";
import { PracticeFinanceApp } from "@/components/practice-finance/practice-finance-app";
import type { PracticeFinanceData } from "@/lib/practice-finance/data";
import { PAGE_STUDIO_PARAM } from "@/lib/studio/page-studio";

import { importExpensesAction, saveExpenseAction, saveRecurringAction, uploadReceiptAction, voidExpenseAction } from "./actions";

export function BooksClient({ data, studioId }: { data: PracticeFinanceData; studioId: string }) {
  const api: PracticeFinanceApi = {
    saveExpense: (input) => saveExpenseAction(input),
    voidExpense: (id) => voidExpenseAction(id),
    importExpenses: (forms) => importExpensesAction(forms),
    saveRecurring: (input) => saveRecurringAction(input),
    uploadReceipt: async (file) => {
      const fd = new FormData();
      fd.set("file", file);
      const r = await uploadReceiptAction(fd);
      return r.ok ? { ...r, previewUrl: file.type.startsWith("image/") ? URL.createObjectURL(file) : null } : r;
    },
    exportForAccountant: async ({ from, to }) => {
      const q = new URLSearchParams({ from, to, [PAGE_STUDIO_PARAM]: studioId });
      window.location.assign(`/financials/books/export.zip?${q.toString()}`);
      return { ok: true };
    },
  };
  return <PracticeFinanceApp data={data} api={api} />;
}
