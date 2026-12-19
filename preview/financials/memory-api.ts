import JSZip from "jszip";

import type { PracticeFinanceApi } from "@/components/practice-finance/api";
import { buildAccountantExport } from "@/lib/practice-finance/accountant-export";
import type { PracticeFinanceData } from "@/lib/practice-finance/data";
import { validateExpense, type ExpenseDraft, type PracticeExpense } from "@/lib/practice-finance/expense";
import { buildProfitAndLoss } from "@/lib/practice-finance/profit-and-loss";
import { checkReceiptUpload, fixtureReceiptReader, sha256Hex } from "@/lib/practice-finance/receipt-capture";
import { planRecurring, recurringFrequencyValid } from "@/lib/practice-finance/recurring";

import { paymentsFrom, type SyntheticVisit } from "./synthetic";

const SAMPLE_READ = { vendor: "Sanis Health Inc.", date: "2026-12-12", total: "96.05", tax: "11.05", taxName: "HST", currency: "CAD" };

export function memoryApi(data: PracticeFinanceData, visits: readonly SyntheticVisit[], getExpenses: () => readonly PracticeExpense[], log: (s: string) => void): PracticeFinanceApi {
  const seen = new Map<string, PracticeExpense>();
  const reader = fixtureReceiptReader({ sample: SAMPLE_READ }, () => "sample");
  const make = (d: ExpenseDraft, id?: string): PracticeExpense => ({ ...d, recurringTemplateId: d.recurringTemplateId ?? null, id: id ?? crypto.randomUUID(), studioId: "demo", voidedAt: null, createdAt: new Date().toISOString() });
  return {
    async saveExpense({ id, clientRequestId, form }) {
      const v = validateExpense(form, data.studio.currency, data.todayLocal);
      if (!v.ok) return { ok: false, errors: v.errors };
      const again = seen.get(clientRequestId);
      if (again && !id) return { ok: true, expense: again };
      const expense = make(v.draft, id);
      if (!id) seen.set(clientRequestId, expense);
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
      const { incurredOn: _ignored, receiptId: _r, receiptSha256: _s, ...template } = v.draft;
      const recurring = { id, studioId: "demo", frequency, nextDate: firstDate, anchorDay: Number(firstDate.slice(8, 10)), endDate, occurrences: 0, paused: false, template };
      const plan = planRecurring(recurring, data.todayLocal);
      log(`Simulated: repeating expense set up, ${plan.due.length} created up to today`);
      return { ok: true, recurring: { ...recurring, nextDate: plan.nextDate, occurrences: plan.occurrences }, created: plan.due.map((d) => make(d.draft)) };
    },
    async importExpenses(forms) {
      const created: PracticeExpense[] = [];
      for (const [i, f] of forms.entries()) {
        const v = validateExpense(f, data.studio.currency, data.todayLocal);
        if (!v.ok) return { ok: false, message: `Row ${i + 2}: ${Object.values(v.errors)[0]}` };
        created.push(make(v.draft));
      }
      log(`Simulated: imported ${created.length} expenses`);
      return { ok: true, created };
    },
    async exportForAccountant({ from, to }) {
      const pnl = buildProfitAndLoss({ currency: data.studio.currency, period: { start: from, end: to }, revenue: data.revenue, expenses: getExpenses() });
      if (!pnl.ok) return { ok: false, message: `Nothing was exported. Revenue for ${pnl.months.join(", ")} isn't available for these dates.` };
      const expenses = getExpenses().filter((e) => e.incurredOn >= from && e.incurredOn <= to);
      const receiptFiles = new Map<string, string>();
      for (const e of expenses) if (e.receiptId && e.voidedAt === null) receiptFiles.set(e.id, `receipts/${e.incurredOn}-${(e.vendor ?? "receipt").replace(/[^A-Za-z0-9]+/g, "-")}-${e.id.slice(5, 9)}.txt`);
      const built = buildAccountantExport({
        studioName: data.studio.name, currency: data.studio.currency, taxLabel: data.studio.taxLabel, pnl, expenses,
        payments: paymentsFrom(visits, from, to),
        receiptFiles,
        outstanding: { status: "included", rows: [{ visitDate: "2026-12-04", balanceCents: 7500, ageDays: 14 }, { visitDate: "2026-11-12", balanceCents: 4500, ageDays: 36 }] },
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
