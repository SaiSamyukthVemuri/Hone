"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import type { CategoryRulesApi, OverviewReads, PracticeFinanceApi } from "@/components/practice-finance/api";
import { PracticeFinanceApp } from "@/components/practice-finance/practice-finance-app";
import type { PracticeFinanceData } from "@/lib/practice-finance/data";
import { olderUnavailable, withOlder, type OlderBooks } from "@/lib/practice-finance/older-books";
import { PAGE_STUDIO_PARAM } from "@/lib/studio/page-studio";

import { answerFeeOverlapAction, bulkCategorizeAction, checkStripeFeesAction, discardReceiptAction, importBatchAction, importHistoryAction, reconcileCurrencyAction, reverseBatchAction, saveBudgetsAction, saveCategoriesAction, saveExpenseAction, saveIncomeAction, saveRecurringAction, setStripeFeesFromAction, uploadReceiptAction, voidExpenseAction, voidIncomeAction } from "./actions";
import { readOutstandingAction, readServiceBookAction } from "./overview-actions";
import { applyExpenseRulesAction, dismissRuleSuggestionAction, loadExpenseRulesAction, removeExpenseRuleAction, saveExpenseRuleAction, undoExpenseRulesAction } from "./rules-actions";

const rules: CategoryRulesApi = {
  load: () => loadExpenseRulesAction(),
  save: (input) => saveExpenseRuleAction(input),
  remove: (input) => removeExpenseRuleAction(input),
  dismiss: (input) => dismissRuleSuggestionAction(input),
  apply: (changes) => applyExpenseRulesAction(changes),
  undo: (runId) => undoExpenseRulesAction(runId),
};

const shownBefore = new WeakSet<OverviewReads>();
const SETTLE_MS = 15_000;

// Constraint: older months shown before a refresh stay until new ones arrive, only for that studio.
function useAllMonths(data: PracticeFinanceData, studioId: string): PracticeFinanceData {
  const [arrived, setArrived] = useState<{ studioId: string; older: OlderBooks } | null>(null);
  const { older, loadingMonths } = data;
  useEffect(() => {
    let wanted = true;
    const show = (value: OlderBooks) => { if (wanted) setArrived({ studioId, older: value }); };
    // Constraint: a streamed promise's then() returns nothing in the browser, so nothing is chained here.
    void older?.then(show, () => show(olderUnavailable(loadingMonths ?? [])));
    return () => { wanted = false; };
  }, [older, loadingMonths, studioId]);
  return useMemo(() => (older && arrived?.studioId === studioId ? withOlder(data, arrived.older) : data), [data, older, arrived, studioId]);
}

export function BooksClient({ data: first, reads, studioId }: { data: PracticeFinanceData; reads: OverviewReads; studioId: string }) {
  const data = useAllMonths(first, studioId);
  const [incomplete, setIncomplete] = useState<string | null>(null);
  const router = useRouter();
  const arrived = useRef(0);
  useEffect(() => {
    arrived.current = Date.now();
    // Constraint: the browser's Back button brings back the page as it was left, so its figures are read again.
    if (shownBefore.has(reads)) router.refresh();
    return () => { shownBefore.add(reads); };
  }, [reads, router]);
  // Constraint: one refresh reads all of Books, so quick taps between the sections do not repeat it.
  const onReturn = () => { if (Date.now() - arrived.current > SETTLE_MS) router.refresh(); };
  if (incomplete) return <section role="status">{incomplete}</section>;
  const api: PracticeFinanceApi = {
    loadServiceBook: (start, end) => readServiceBookAction(studioId, start, end),
    loadOutstanding: () => readOutstandingAction(studioId),
    rules,
    saveExpense: (input) => saveExpenseAction(input),
    voidExpense: (id) => voidExpenseAction(id),
    reconcileCurrency: (input) => reconcileCurrencyAction(input),
    saveRecurring: async (input) => {
      const result = await saveRecurringAction(input);
      if (!result.ok && "saved" in result) setIncomplete(result.message);
      return result;
    },
    discardReceipt: (id) => discardReceiptAction(id),
    bulkCategorize: (ids, key) => bulkCategorizeAction(ids, key),
    saveCategories: (set) => saveCategoriesAction(set),
    saveBudgets: (plan) => saveBudgetsAction(plan),
    saveIncome: (input) => saveIncomeAction(input),
    voidIncome: (id) => voidIncomeAction(id),
    importHistory: (start, end) => importHistoryAction(studioId, start, end),
    importBatch: async (input) => {
      try {
        const result = await importBatchAction(input);
        if (!result.ok && result.incomplete) setIncomplete(result.message);
        return result;
      } catch {
        const message = "Import status is unknown. Reload Books and review Past imports before retrying.";
        setIncomplete(message);
        return { ok: false, message };
      }
    },
    reverseBatch: (id) => reverseBatchAction(id),
    setStripeFeesFrom: (from) => setStripeFeesFromAction(from),
    checkStripeFees: () => checkStripeFeesAction(),
    answerFeeOverlap: (ids, answer) => answerFeeOverlapAction(ids, answer),
    uploadReceipt: async (file) => {
      const fd = new FormData();
      fd.set("file", file);
      const r = await uploadReceiptAction(fd);
      return r.ok ? { ...r, previewFile: file.type.startsWith("image/") ? file : null } : r;
    },
    exportForAccountant: async ({ from, to }) => {
      const q = new URLSearchParams({ from, to, [PAGE_STUDIO_PARAM]: studioId });
      let res: Response;
      try {
        res = await fetch(`/financials/books/export.zip?${q.toString()}`, { cache: "no-store" });
      } catch {
        return { ok: false, message: "The export couldn't be made. Check your connection and try again." };
      }
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { problems?: unknown } | null;
        const problems = Array.isArray(body?.problems) ? body.problems.filter((p): p is string => typeof p === "string") : [];
        return { ok: false, message: problems.length > 0 ? `Nothing was exported. ${problems.join(" ")}` : "Nothing was exported. Try again." };
      }
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download = `accountant-export-${from}-to-${to}.zip`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      return { ok: true };
    },
  };
  return <PracticeFinanceApp data={data} api={api} reads={reads} onReturn={onReturn} />;
}
