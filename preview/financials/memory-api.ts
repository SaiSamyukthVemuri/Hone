import JSZip from "jszip";

import type { PracticeFinanceApi } from "@/components/practice-finance/api";
import { buildAccountantExport } from "@/lib/practice-finance/accountant-export";
import type { PracticeFinanceData } from "@/lib/practice-finance/data";
import { categorySetProblem, isCategoryKey, type CategorySet } from "@/lib/practice-finance/categories";
import { validateExpense, type ExpenseDraft, type PracticeExpense } from "@/lib/practice-finance/expense";
import { validateIncome, type ExternalIncome } from "@/lib/practice-finance/income";
import { buildProfitAndLoss } from "@/lib/practice-finance/profit-and-loss";
import { checkReceiptUpload, fixtureReceiptReader, sha256Hex } from "@/lib/practice-finance/receipt-capture";
import { planRecurring, recurringFrequencyValid } from "@/lib/practice-finance/recurring";

import { parseMoneyText } from "@/lib/practice-finance/money-text";

import { memoryRules } from "./memory-rules";
import { paymentsFrom, type SyntheticVisit } from "./synthetic";
import { syntheticReads } from "./synthetic-overview";
import { syntheticFees } from "./synthetic-fees";

const SAMPLE_READ = { vendor: "Sanis Health Inc.", date: "2026-12-12", total: "96.05", tax: "11.05", taxName: "HST", currency: "CAD" };

export type Live = { expenses: () => readonly PracticeExpense[]; categories: () => CategorySet; income: () => readonly ExternalIncome[] };

export function memoryApi(data: PracticeFinanceData, visits: readonly SyntheticVisit[], live: Live, log: (s: string) => void, overview: Pick<PracticeFinanceApi, "loadServiceBook" | "loadOutstanding"> = syntheticReads(data, visits, data.studio.practitionerCount > 1)): PracticeFinanceApi {
  let savedCategories: CategorySet = data.categories;
  const ruled = memoryRules(live.expenses, () => savedCategories, log);
  const getExpenses = ruled.current;
  let fees = data.stripeFees ?? null;
  const seen = new Map<string, PracticeExpense>();
  const batchSeen = new Map<string, { expenses: PracticeExpense[]; income: ExternalIncome[] }>();
  const reader = fixtureReceiptReader({ sample: SAMPLE_READ }, () => "sample");
  const make = (d: ExpenseDraft, id?: string, batch: string | null = null): PracticeExpense => ({ ...d, description: d.description ?? null, lines: d.lines ?? null, receiptReference: d.receiptReference ?? null, importBatchId: batch, recurringTemplateId: d.recurringTemplateId ?? null, id: id ?? crypto.randomUUID(), studioId: "demo", voidedAt: null, createdAt: new Date().toISOString() });
  const incomeFrom = (d: Omit<ExternalIncome, "id" | "voidedAt" | "importBatchId">, batch: string | null): ExternalIncome => ({ ...d, id: crypto.randomUUID(), importBatchId: batch, voidedAt: null });
  return {
    loadServiceBook: overview.loadServiceBook,
    loadOutstanding: overview.loadOutstanding,
    rules: ruled.api,
    async saveExpense({ id, clientRequestId, form }) {
      const v = validateExpense(form, data.studio.currency, data.todayLocal, savedCategories);
      if (!v.ok) return { ok: false, errors: v.errors, ...(v.lineErrors ? { lineErrors: v.lineErrors } : {}) };
      const again = seen.get(clientRequestId);
      if (again && !id) return { ok: true, expense: again };
      const expense = make(v.draft, id);
      if (!id) seen.set(clientRequestId, expense);
      else if (getExpenses().find((e) => e.id === id)?.categoryKey !== expense.categoryKey) ruled.ownerMoved(id, expense.categoryKey);
      ruled.put(expense);
      log(id ? "Simulated: expense updated" : "Simulated: expense saved");
      return { ok: true, expense };
    },
    async voidExpense() { log("Simulated: expense removed (kept in history)"); return { ok: true }; },
    async uploadReceipt(file) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const check = checkReceiptUpload(bytes, file.name);
      if (!check.ok) return { ok: false, message: check.reason === "too_large" ? "That file is over 10 MB." : "Use a photo (JPEG, PNG, HEIC) or a PDF." };
      const sha256 = await sha256Hex(bytes);
      await new Promise((r) => setTimeout(r, 700));
      const read = await reader.read({ bytes, mediaType: check.mediaType });
      log("Simulated: receipt kept and read with synthetic fields. Nothing left this browser.");
      return { ok: true, receiptId: crypto.randomUUID(), sha256, read, previewUrl: check.mediaType.startsWith("image/") ? URL.createObjectURL(file) : null };
    },
    async saveRecurring({ frequency, firstDate, endDate, form }) {
      if (!recurringFrequencyValid(frequency)) return { ok: false, message: "Choose how often it repeats." };
      const v = validateExpense(form, data.studio.currency, data.todayLocal);
      if (!v.ok) return { ok: false, message: Object.values(v.errors)[0] ?? "Check the expense." };
      const id = crypto.randomUUID();
      if (v.draft.lines) return { ok: false, message: "A repeating expense can't be split. Save it with one category." };
      const { incurredOn: _ignored, receiptId: _r, receiptSha256: _s, ...template } = v.draft;
      const recurring = { id, studioId: "demo", frequency, nextDate: firstDate, anchorDay: Number(firstDate.slice(8, 10)), endDate, occurrences: 0, paused: false, template };
      const plan = planRecurring(recurring, data.todayLocal);
      log(`Simulated: repeating expense set up, ${plan.due.length} created up to today`);
      return { ok: true, recurring: { ...recurring, nextDate: plan.nextDate, occurrences: plan.occurrences }, created: plan.due.map((d) => make(d.draft)) };
    },
    async reconcileCurrency({ kind, id, amount }) {
      const money = parseMoneyText(amount, data.studio.currency);
      if (!money.ok || money.currency !== data.studio.currency || money.cents <= 0) return { ok: false, message: `Enter the amount in ${data.studio.currency}, for example 97.61.` };
      if (kind === "expense") {
        const e = getExpenses().find((x) => x.id === id);
        if (!e) return { ok: false, message: "It couldn't be found." };
        log(`Simulated: ${e.currency} ${e.totalCents / 100} recorded as ${data.studio.currency} ${money.cents / 100}; both kept`);
        return { ok: true, expense: { ...e, currency: data.studio.currency, originalCurrency: e.currency, originalAmountCents: e.totalCents, totalCents: Math.sign(e.totalCents) * money.cents, taxCents: 0, taxRecoverable: false, lines: null } };
      }
      log("Simulated: amount recorded in the studio's currency; the original is kept");
      return { ok: true };
    },
    async discardReceipt() { log("Simulated: receipt file deleted from private storage"); return { ok: true }; },
    async bulkCategorize(ids, key) {
      if (!isCategoryKey(key, savedCategories)) return { ok: false, message: "Choose a current category." };
      const updated = getExpenses().filter((e) => ids.includes(e.id) && e.voidedAt === null && !(e.lines && e.lines.length >= 2)).map((e) => ({ ...e, categoryKey: key }));
      for (const e of updated) { ruled.put(e); ruled.ownerMoved(e.id, key); }
      log(`Simulated: ${updated.length} expenses moved`);
      return { ok: true, updated };
    },
    async saveCategories(set) {
      const problem = categorySetProblem(set, savedCategories);
      if (problem) return { ok: false, message: problem };
      savedCategories = set;
      log("Simulated: categories saved");
      return { ok: true, set };
    },
    async saveBudgets() { log("Simulated: budgets saved"); return { ok: true }; },
    async saveIncome({ form }) {
      const v = validateIncome(form, data.studio.currency, data.todayLocal, data.honeRevenueFrom);
      if (!v.ok) return { ok: false, errors: v.errors };
      log("Simulated: income saved");
      return { ok: true, income: incomeFrom(v.draft, null) };
    },
    async voidIncome() { log("Simulated: income removed (kept in history)"); return { ok: true }; },
    async importHistory(start, end) {
      return {
        expenses: getExpenses().filter(x => x.incurredOn >= start && x.incurredOn <= end),
        income: live.income().filter(x => x.receivedOn >= start && x.receivedOn <= end),
      };
    },
    async importBatch({ clientRequestId, source, expenses: ex, income: inc }) {
      const again = batchSeen.get(clientRequestId);
      const made = again ?? { expenses: [] as PracticeExpense[], income: [] as ExternalIncome[] };
      if (!again) {
        for (const [i, f] of ex.entries()) { const v = validateExpense(f, data.studio.currency, data.todayLocal, savedCategories); if (!v.ok) return { ok: false, message: `Expense ${i + 1}: ${Object.values(v.errors)[0]}` }; made.expenses.push(make(v.draft, undefined, clientRequestId)); }
        for (const [i, f] of inc.entries()) { const v = validateIncome(f, data.studio.currency, data.todayLocal, data.honeRevenueFrom); if (!v.ok) return { ok: false, message: `Income ${i + 1}: ${Object.values(v.errors)[0]}` }; made.income.push(incomeFrom(v.draft, clientRequestId)); }
        batchSeen.set(clientRequestId, made);
      }
      log(`Simulated: imported ${made.expenses.length} expenses and ${made.income.length} income rows as one batch`);
      return { ok: true, batch: { id: clientRequestId, createdAt: new Date().toISOString(), source, expenseCount: made.expenses.length, incomeCount: made.income.length, reversedAt: null }, ...made };
    },
    async setStripeFeesFrom(from) {
      fees = syntheticFees(visits, data.activity.status === "available" ? data.activity.appointments : [], from);
      log(from ? `Simulated: Stripe's fees used from ${from}` : "Simulated: Stripe's fees no longer used");
      return { ok: true, fees };
    },
    async checkStripeFees() { log("Simulated: Stripe checked"); return fees ? { ok: true, fees } : { ok: false, message: "Stripe's own fees aren't switched on yet." }; },
    async answerFeeOverlap(ids, answer) {
      const updated = getExpenses().filter((e) => ids.includes(e.id)).map((e) => ({ ...e, stripeFeeOverlap: answer }));
      log("Simulated: answer saved on the expense");
      return { ok: true, updated };
    },
    async reverseBatch() { log("Simulated: import undone; its rows stay in history"); return { ok: true }; },
    async exportForAccountant({ from, to }) {
      const pnl = buildProfitAndLoss({ currency: data.studio.currency, period: { start: from, end: to }, revenue: data.revenue, expenses: getExpenses(), categories: live.categories(), income: live.income(), stripeFees: fees });
      if (!pnl.ok) return { ok: false, message: `Nothing was exported. Revenue for ${pnl.months.join(", ")} isn't available for these dates.` };
      const expenses = getExpenses().filter((e) => e.incurredOn >= from && e.incurredOn <= to);
      const receiptFiles = new Map<string, string>();
      for (const e of expenses) if (e.receiptId && e.voidedAt === null) receiptFiles.set(e.id, `receipts/${e.incurredOn}-${(e.vendor ?? "receipt").replace(/[^A-Za-z0-9]+/g, "-")}-${e.id.slice(5, 9)}.txt`);
      const built = buildAccountantExport({
        studioName: data.studio.name, currency: data.studio.currency, taxLabel: data.studio.taxLabel, pnl, expenses, categories: live.categories(), income: live.income(),
        payments: paymentsFrom(visits, from, to, data.activity.status === "available" ? data.activity.appointments : []),
        receiptFiles, stripeFees: fees ? { book: fees, todayLocal: data.todayLocal } : null,
        outstanding: { status: "not_available", reason: "The Outstanding list (#2399) is not on Hone main yet." },
      });
      if (!built.ok) return { ok: false, message: `Nothing was exported. ${built.problems.join(" ")}` };
      const zip = new JSZip();
      for (const f of built.files) zip.file(f.name, f.name.endsWith(".csv") ? `\ufeff${f.text}` : f.text);
      for (const name of receiptFiles.values()) zip.file(name, "Synthetic receipt placeholder for the demo.");
      const blob = await zip.generateAsync({ type: "blob" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `accountant-export-${from}-to-${to}.zip`;
      a.click();
      log(`Simulated: export made with ${built.files.length} files and ${receiptFiles.size} synthetic receipts`);
      return { ok: true };
    },
  };
}
