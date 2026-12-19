import { moneyAmountProblem, parseScaled } from "@/lib/vendor/freshbos/money";

import { categoryFor, INCOME_CATEGORIES, pickableCategories, type CategorySet } from "./categories";
import type { ExpenseFormInput, PracticeExpense } from "./expense";
import { validateExpense } from "./expense";
import { honeCoverageProblem, type ExternalIncome, type ExternalIncomeInput } from "./income";

export type ColumnKey = "date" | "amount" | "type" | "category" | "vendor" | "description" | "method" | "receipt" | "tax" | "notes";
export type ColumnMap = Partial<Record<ColumnKey, string>>;

export const COLUMN_LABEL: Record<ColumnKey, string> = {
  date: "Date", amount: "Amount", type: "Income or expense", category: "Category", vendor: "Paid to or from",
  description: "Description", method: "Payment method", receipt: "Receipt", tax: "Tax", notes: "Notes",
};
export const REQUIRED_COLUMNS: readonly ColumnKey[] = ["date", "amount", "category"];

const GUESS: Record<ColumnKey, readonly string[]> = {
  date: ["date", "transaction date", "date paid", "paid on"],
  amount: ["amount", "total", "total paid", "cost", "price"],
  type: ["type", "income/expense", "kind", "money in/out"],
  category: ["category", "categories", "tag", "tags"],
  vendor: ["vendor", "merchant", "paid to", "payee", "store", "from"],
  description: ["name", "description", "item", "title", "details"],
  method: ["payment method", "method", "paid with", "card"],
  receipt: ["receipt", "receipts", "files", "attachment", "files & media"],
  tax: ["tax", "hst", "gst", "sales tax"],
  notes: ["notes", "note", "comments"],
};

export function guessColumns(headers: readonly string[]): ColumnMap {
  const map: ColumnMap = {};
  const used = new Set<string>();
  for (const key of Object.keys(GUESS) as ColumnKey[]) {
    const hit = headers.find((h) => !used.has(h) && GUESS[key].includes(h.trim().toLowerCase()));
    if (hit) { map[key] = hit; used.add(hit); }
  }
  return map;
}

export type CategoryTarget = { kind: "expense"; key: string } | { kind: "income"; key: string } | { kind: "skip" };
export type CategoryMap = Record<string, CategoryTarget>;

export function sourceCategories(rows: ReadonlyArray<Record<string, string>>, map: ColumnMap): string[] {
  const col = map.category;
  if (!col) return [];
  return [...new Set(rows.map((r) => (r[col] ?? "").trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));
}

export function guessCategoryMap(names: readonly string[], set: CategorySet): CategoryMap {
  const out: CategoryMap = {};
  for (const n of names) {
    const t = n.toLowerCase();
    const inc = INCOME_CATEGORIES.find((c) => c.label.toLowerCase() === t || c.key === t);
    const exp = pickableCategories(set).find((c) => c.label.toLowerCase() === t || c.key === t);
    out[n] = inc ? { kind: "income", key: inc.key } : exp ? { kind: "expense", key: exp.key } : { kind: "expense", key: "other" };
  }
  return out;
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

export function parseSourceDate(text: string): string | null {
  const t = text.trim();
  let y: number, m: number, d: number;
  let hit = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/.exec(t);
  if (hit) { y = +hit[1]!; m = +hit[2]!; d = +hit[3]!; }
  else if ((hit = /^([A-Za-z]+)\.? (\d{1,2}), (\d{4})/.exec(t))) {
    m = MONTHS.findIndex((x) => x.startsWith(hit![1]!.toLowerCase().slice(0, 3))) + 1;
    d = +hit[2]!; y = +hit[3]!;
    if (m === 0) return null;
  } else return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

export function parseSourceAmount(text: string): number | null {
  const neg = /^\s*(-|\()/.test(text);
  const v = text.replace(/[()$,\s]|CAD|USD|-/gi, "");
  if (!v || moneyAmountProblem(v)) return null;
  const s = parseScaled(v, 2);
  if (s === null) return null;
  return neg ? -Number(s) : Number(s);
}

const isIncomeType = (t: string) => /^(income|revenue|sale|sales|money in|in)$/i.test(t.trim());

export type PlannedRow = {
  readonly line: number;
  readonly date: string | null;
  readonly cents: number;
  readonly sourceCategory: string;
  readonly kind: "expense" | "income" | "skipped";
  readonly status: "ready" | "duplicate" | "covered_by_hone" | "skipped" | "error";
  readonly reason: string | null;
  readonly expense: ExpenseFormInput | null;
  readonly income: ExternalIncomeInput | null;
  readonly receiptReference: string | null;
};

export type ImportPlan = {
  readonly rows: readonly PlannedRow[];
  readonly totals: Record<PlannedRow["status"], { count: number; cents: number }>;
  readonly sourceCents: number;
  readonly balanced: boolean;
};

const cents2 = (n: number) => `${Math.trunc(n / 100)}.${String(Math.abs(n) % 100).padStart(2, "0")}`;
const near = (a: string | null, b: string | null) => (a ?? "").trim().toLowerCase() === (b ?? "").trim().toLowerCase();

// Constraint: Hone's own income is never imported; each row has one outcome, so totals reconcile.
export function planImport(input: {
  rows: ReadonlyArray<Record<string, string>>;
  columns: ColumnMap;
  categoryMap: CategoryMap;
  currency: string;
  todayLocal: string;
  honeRevenueFrom: string | null;
  categories: CategorySet;
  existingExpenses: readonly PracticeExpense[];
  existingIncome: readonly ExternalIncome[];
}): ImportPlan {
  const col = (r: Record<string, string>, k: ColumnKey) => (input.columns[k] ? (r[input.columns[k]!] ?? "").trim() : "");
  const seen = new Set<string>();
  const rows: PlannedRow[] = input.rows.map((r, i) => {
    const line = i + 2;
    const sourceCategory = col(r, "category");
    const date = parseSourceDate(col(r, "date"));
    const signed = parseSourceAmount(col(r, "amount"));
    const cents = signed === null ? 0 : Math.abs(signed);
    const base = { line, date, cents, sourceCategory, receiptReference: col(r, "receipt") || null, expense: null, income: null };
    if (!date) return { ...base, kind: "skipped", status: "error", reason: "The date couldn't be read. Use a date like 2026-12-03 or December 3, 2026." };
    if (signed === null || cents === 0) return { ...base, kind: "skipped", status: "error", reason: "The amount couldn't be read." };
    if (date > input.todayLocal) return { ...base, kind: "skipped", status: "error", reason: "The date is in the future." };
    const target = input.categoryMap[sourceCategory] ?? (input.columns.category ? undefined : { kind: "expense", key: "other" } as const);
    if (!target) return { ...base, kind: "skipped", status: "error", reason: "Choose where this category goes." };
    const typeText = col(r, "type");
    const income = target.kind === "income" || (typeText !== "" && isIncomeType(typeText));
    if (target.kind === "skip") return { ...base, kind: "skipped", status: "skipped", reason: "You chose to skip this category." };
    const taxCents = parseSourceAmount(col(r, "tax") || "0");
    if (income) {
      const key = target.kind === "income" ? target.key : "retail";
      const covered = honeCoverageProblem(key, date, input.honeRevenueFrom);
      const form: ExternalIncomeInput = { receivedOn: date, categoryKey: key, amount: cents2(cents), tax: cents2(Math.abs(taxCents ?? 0)), description: col(r, "description") || col(r, "vendor") };
      if (covered) return { ...base, kind: "income", status: "covered_by_hone", reason: covered, income: form };
      const sig = `i|${date}|${cents}|${key}`;
      const dupe = input.existingIncome.some((x) => x.voidedAt === null && x.receivedOn === date && x.amountCents === cents && x.categoryKey === key) ? "Already in your income." : seen.has(sig) ? "Repeats an earlier row in this file." : null;
      seen.add(sig);
      return { ...base, kind: "income", status: dupe ? "duplicate" : "ready", reason: dupe, income: form };
    }
    const vendor = col(r, "vendor");
    const form: ExpenseFormInput = {
      incurredOn: date, vendor, categoryKey: target.kind === "expense" ? target.key : "other", total: cents2(cents), tax: taxCents ? cents2(Math.abs(taxCents)) : "",
      taxRecoverable: true, businessUsePercent: "100", paymentMethod: guessMethod(col(r, "method")), notes: col(r, "notes"), description: col(r, "description"), receiptId: null, receiptSha256: null,
    };
    const v = validateExpense(form, input.currency, input.todayLocal, input.categories);
    if (!v.ok) return { ...base, kind: "expense", status: "error", reason: Object.values(v.errors).filter((x) => typeof x === "string").join(" "), expense: form };
    const sig = `e|${date}|${cents}|${vendor.toLowerCase()}`;
    const ref = base.receiptReference;
    const book = input.existingExpenses.find((x) => x.voidedAt === null && x.incurredOn === date && x.totalCents === cents && (near(x.vendor, vendor) || (ref !== null && x.receiptReference === ref)));
    const dupe = book ? `Already in your expenses (${categoryFor(book.categoryKey, input.categories).label}).` : seen.has(sig) ? "Repeats an earlier row in this file." : null;
    seen.add(sig);
    return { ...base, kind: "expense", status: dupe ? "duplicate" : "ready", reason: dupe, expense: form };
  });
  const totals = { ready: { count: 0, cents: 0 }, duplicate: { count: 0, cents: 0 }, covered_by_hone: { count: 0, cents: 0 }, skipped: { count: 0, cents: 0 }, error: { count: 0, cents: 0 } };
  for (const r of rows) { totals[r.status].count++; totals[r.status].cents += r.cents; }
  const sourceCents = rows.reduce((a, r) => a + r.cents, 0);
  const balanced = Object.values(totals).reduce((a, t) => a + t.cents, 0) === sourceCents && Object.values(totals).reduce((a, t) => a + t.count, 0) === rows.length;
  return { rows, totals, sourceCents, balanced };
}

function guessMethod(text: string): string {
  const t = text.toLowerCase();
  if (/e-?transfer|interac/.test(t)) return "e_transfer";
  if (/debit/.test(t)) return "debit";
  if (/cash/.test(t)) return "cash";
  if (/cheque|check|bank|eft/.test(t)) return "bank";
  if (/visa|master|amex|credit|card/.test(t)) return "card";
  return "other";
}
