import { categoryFor, incomeChoices, pickableCategories, type CategorySet } from "./categories";
import type { ExpenseFormInput, PracticeExpense, TaxPolicy } from "./expense";
import { registrationAt, validateExpense } from "./expense";
import { honeCoverageProblem, type ExternalIncome, type ExternalIncomeInput } from "./income";
import { currencyLabel, parseMoneyText } from "./money-text";

export type ColumnKey = "date" | "month" | "amount" | "incomeAmount" | "type" | "category" | "incomeCategory" | "vendor" | "description" | "method" | "receipt" | "tax" | "notes";
export type ColumnMap = Partial<Record<ColumnKey, string>>;

export const COLUMN_LABEL: Record<ColumnKey, string> = {
  date: "Date", month: "Month (checked against the date)", amount: "Amount or cost", incomeAmount: "Income amount", type: "Income or expense",
  category: "Category or expense category", incomeCategory: "Income category", vendor: "Paid to or from",
  description: "Description", method: "Payment method", receipt: "Receipt or invoice", tax: "Tax", notes: "Notes",
};
export const REQUIRED_COLUMNS: readonly ColumnKey[] = ["date"];

export function columnsReady(map: ColumnMap): boolean {
  return Boolean(map.date) && Boolean(map.amount || map.incomeAmount) && Boolean(map.category || map.incomeCategory);
}

const GUESS: Record<ColumnKey, readonly string[]> = {
  date: ["date", "transaction date", "date paid", "paid on"],
  month: ["month"],
  amount: ["total cost", "amount", "total", "total paid", "cost", "price", "expense amount"],
  incomeAmount: ["total amount", "income", "income amount", "amount received", "revenue"],
  type: ["type", "income/expense", "kind", "money in/out"],
  category: ["expense categories", "expense category", "category", "categories", "tag", "tags"],
  incomeCategory: ["income categories", "income category"],
  vendor: ["vendor", "merchant", "paid to", "payee", "store", "from"],
  description: ["name", "description", "item", "title", "details"],
  method: ["payment method", "method", "paid with", "card"],
  receipt: ["invoice", "invoices", "receipt", "receipts", "files", "attachment", "files & media"],
  tax: ["tax", "hst", "gst", "gst/hst", "sales tax"],
  notes: ["notes", "note", "comments"],
};

export function guessColumns(headers: readonly string[]): ColumnMap {
  const map: ColumnMap = {};
  const used = new Set<string>();
  for (const key of Object.keys(GUESS) as ColumnKey[]) {
    for (const want of GUESS[key]) {
      const hit = headers.find((h) => !used.has(h) && h.trim().toLowerCase() === want);
      if (hit) { map[key] = hit; used.add(hit); break; }
    }
  }
  return map;
}

export type CategoryTarget = { kind: "expense"; key: string } | { kind: "income"; key: string } | { kind: "skip" };
export type CategoryMap = Record<string, CategoryTarget>;

export function sourceCategories(rows: ReadonlyArray<Record<string, string>>, map: ColumnMap): string[] {
  const cols = [map.category, map.incomeCategory].filter((c): c is string => Boolean(c));
  return [...new Set(rows.flatMap((r) => cols.map((c) => (r[c] ?? "").trim())).filter(Boolean))].sort((a, b) => a.localeCompare(b));
}

export function incomeSourceCategories(rows: ReadonlyArray<Record<string, string>>, map: ColumnMap): Set<string> {
  const col = map.incomeCategory;
  return new Set(col ? rows.map((r) => (r[col] ?? "").trim()).filter(Boolean) : []);
}

export function guessCategoryMap(names: readonly string[], set: CategorySet, incomeNames: ReadonlySet<string> = new Set()): CategoryMap {
  const out: CategoryMap = {};
  for (const n of names) {
    const t = n.toLowerCase();
    const inc = incomeChoices(set).find((c) => c.label.toLowerCase() === t || c.key === t);
    const exp = pickableCategories(set).find((c) => c.label.toLowerCase() === t || c.key === t);
    if (incomeNames.has(n)) {
      const key = inc?.key ?? (/electroly|treatment|session|consult/.test(t) ? "electrolysis" : /retail|product|aftercare|shop|sale/.test(t) ? "retail" : null);
      if (key) out[n] = { kind: "income", key };
      continue;
    }
    out[n] = inc ? { kind: "income", key: inc.key } : exp ? { kind: "expense", key: exp.key } : { kind: "expense", key: "other" };
  }
  return out;
}

const MONTH_NAME = /^([A-Za-z]{3,9})\.? (\d{4})$/;
export function parseSourceMonth(text: string): string | null {
  const t = text.trim();
  let hit = /^(\d{4})-(\d{1,2})$/.exec(t);
  if (hit) return +hit[2]! >= 1 && +hit[2]! <= 12 ? `${hit[1]}-${hit[2]!.padStart(2, "0")}` : null;
  hit = MONTH_NAME.exec(t);
  if (hit) {
    const name = hit[1]!.toLowerCase();
    const m = MONTHS.findIndex((x) => x === name || x.slice(0, 3) === name || (name === "sept" && x === "september")) + 1;
    return m > 0 ? `${hit[2]}-${String(m).padStart(2, "0")}` : null;
  }
  const d = parseSourceDate(t);
  return d ? d.slice(0, 7) : null;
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

export function parseSourceAmount(text: string, studioCurrency = "CAD"): number | null {
  const r = parseMoneyText(text, studioCurrency);
  return r.ok && r.currency === studioCurrency.toUpperCase() ? r.cents : null;
}

const isIncomeType = (t: string) => /^(income|revenue|sale|sales|money in|in)$/i.test(t.trim());

export type RowStatus = "ready" | "duplicate" | "covered_by_hone" | "needs_bank_amount" | "skipped" | "error";

export type PlannedRow = {
  readonly line: number;
  readonly date: string | null;
  readonly cents: number;
  readonly sourceCategory: string;
  readonly kind: "expense" | "income" | "skipped";
  readonly status: RowStatus;
  readonly reason: string | null;
  readonly expense: ExpenseFormInput | null;
  readonly income: ExternalIncomeInput | null;
  readonly receiptReference: string | null;
  readonly original: { readonly currency: string; readonly cents: number } | null;
};

export type ImportPlan = {
  readonly rows: readonly PlannedRow[];
  readonly totals: Record<RowStatus, { count: number; cents: number }>;
  readonly sourceCents: number;
  readonly otherCurrencies: Readonly<Record<string, number>>;
  readonly balanced: boolean;
};

const cents2 = (n: number) => `${Math.trunc(Math.abs(n) / 100)}.${String(Math.abs(n) % 100).padStart(2, "0")}`;
const near = (a: string | null, b: string | null) => (a ?? "").trim().toLowerCase() === (b ?? "").trim().toLowerCase();

function groupByDate<T>(entries: readonly T[], dateOf: (entry: T) => string): Map<string, T[]> {
  const byDate = new Map<string, T[]>();
  for (const entry of entries) {
    const date = dateOf(entry);
    const day = byDate.get(date);
    if (day) day.push(entry);
    else byDate.set(date, [entry]);
  }
  return byDate;
}

// Constraint: Hone's own income is never imported; each row has one outcome, so totals reconcile per currency.
export function planImport(input: {
  rows: ReadonlyArray<Record<string, string>>;
  columns: ColumnMap;
  categoryMap: CategoryMap;
  currency: string;
  todayLocal: string;
  honeRevenueFrom: string | null;
  categories: CategorySet;
  existingExpenses: readonly Pick<PracticeExpense, "voidedAt" | "incurredOn" | "totalCents" | "vendor" | "receiptReference" | "categoryKey">[];
  existingIncome: readonly Pick<ExternalIncome, "voidedAt" | "receivedOn" | "amountCents" | "categoryKey">[];
  bankAmounts?: Readonly<Record<number, string>>;
  taxPolicy?: TaxPolicy;
}): ImportPlan {
  const studio = input.currency.toUpperCase();
  const col = (r: Record<string, string>, k: ColumnKey) => (input.columns[k] ? (r[input.columns[k]!] ?? "").trim() : "");
  const seen = new Set<string>();
  const expensesByDate = groupByDate(input.existingExpenses, (x) => x.incurredOn);
  const incomeByDate = groupByDate(input.existingIncome, (x) => x.receivedOn);
  const rows: PlannedRow[] = input.rows.map((r, i) => {
    const line = i + 2;
    const costText = col(r, "amount");
    const incomeText = col(r, "incomeAmount");
    const fromIncomeColumn = incomeText !== "" && costText === "";
    const sourceCategory = fromIncomeColumn ? col(r, "incomeCategory") || col(r, "category") : col(r, "category") || col(r, "incomeCategory");
    const date = parseSourceDate(col(r, "date"));
    const base = { line, date, cents: 0, sourceCategory, receiptReference: col(r, "receipt") || null, expense: null, income: null, original: null };
    const parsed = parseMoneyText(fromIncomeColumn ? incomeText : costText, studio);
    const knownCents = parsed.ok && parsed.currency === studio ? parsed.cents : 0;
    const fail = (reason: string): PlannedRow => ({ ...base, cents: knownCents, kind: "skipped", status: "error", reason });
    if (costText !== "" && incomeText !== "") return fail("This row has both a cost and an income amount. Keep one.");
    if (!date) return fail("The date couldn't be read. Use a date like 2026-12-03 or December 3, 2026.");
    const monthText = col(r, "month");
    const month = monthText ? parseSourceMonth(monthText) : null;
    if (monthText && month === null) return fail(`The Month (${monthText}) isn't a real month. Use one like January 2026 or 2026-01, or leave it empty.`);
    if (month !== null && month !== date.slice(0, 7)) return fail(`The Date (${date}) and Month (${monthText}) don't agree.`);
    if (!parsed.ok) return fail(parsed.reason);
    if (parsed.cents === 0) return fail("The amount is zero.");
    if (date > input.todayLocal) return fail("The date is in the future.");
    const signed = parsed.cents;
    const foreign = parsed.currency !== studio;
    const taxText = col(r, "tax");
    const tax = taxText ? parseMoneyText(taxText, parsed.currency) : null;
    if (tax && !tax.ok) return fail(`Tax: ${tax.reason}`);
    if (tax && tax.ok && tax.currency !== parsed.currency) return fail("The tax and the amount are in different currencies.");
    const taxCents = tax && tax.ok ? Math.abs(tax.cents) : 0;
    let cents = signed;
    let original: PlannedRow["original"] = null;
    if (foreign) {
      original = { currency: parsed.currency, cents: signed };
      const bankText = input.bankAmounts?.[line] ?? "";
      const bank = bankText ? parseMoneyText(bankText, studio) : null;
      const label = `${signed < 0 ? "-" : ""}${currencyLabel(parsed.currency)}${cents2(signed)}`;
      if (!bank) return { ...base, kind: fromIncomeColumn ? "income" : "expense", status: "needs_bank_amount", original, reason: `Recorded as ${label}. Enter the ${studio} amount your bank ${signed < 0 ? "refunded" : fromIncomeColumn ? "received" : "charged"}.` };
      if (!bank.ok || bank.currency !== studio || bank.cents === 0) return { ...base, kind: fromIncomeColumn ? "income" : "expense", status: "needs_bank_amount", original, reason: `Enter the bank amount in ${studio}, for example 97.61.` };
      cents = Math.sign(signed) * Math.abs(bank.cents);
    }
    const row = { ...base, cents, original };
    const target = input.categoryMap[sourceCategory] ?? (input.columns.category || input.columns.incomeCategory ? undefined : { kind: "expense", key: "other" } as const);
    if (!target) return { ...row, kind: "skipped", status: "error", reason: "Choose where this category goes." };
    if (target.kind === "skip") return { ...row, kind: "skipped", status: "skipped", reason: "You chose to skip this category." };
    const typeText = col(r, "type");
    const income = fromIncomeColumn || target.kind === "income" || (typeText !== "" && isIncomeType(typeText));
    if (fromIncomeColumn && target.kind === "expense") return { ...row, kind: "skipped", status: "error", reason: "This row is income, but its category goes to an expense category." };
    const refund = cents < 0;
    const foreignFields = original ? { foreignCurrency: original.currency, foreignAmount: cents2(original.cents) } : {};
    if (income) {
      const key = target.kind === "income" ? target.key : "retail";
      if (!incomeChoices(input.categories).some((c) => c.key === key)) return fail("Choose an active income category.");
      const covered = honeCoverageProblem(key, date, input.honeRevenueFrom);
      const form: ExternalIncomeInput = { receivedOn: date, categoryKey: key, amount: cents2(cents), tax: foreign ? "" : cents2(taxCents), description: col(r, "description") || col(r, "vendor"), refund, ...foreignFields };
      if (covered) return { ...row, kind: "income", status: "covered_by_hone", reason: covered, income: form };
      const sig = `i|${date}|${cents}|${key}`;
      const dupe = incomeByDate.get(date)?.some((x) => x.voidedAt === null && x.amountCents === cents && categoryFor(x.categoryKey, input.categories).key === key) ? "Already in your income." : seen.has(sig) ? "Repeats an earlier row in this file." : null;
      seen.add(sig);
      return { ...row, kind: "income", status: dupe ? "duplicate" : "ready", reason: dupe, income: form };
    }
    const vendor = col(r, "vendor");
    const form: ExpenseFormInput = {
      incurredOn: date, vendor, categoryKey: target.kind === "expense" ? target.key : "other", total: cents2(cents), tax: taxCents && !foreign ? cents2(taxCents) : "",
      taxRecoverable: input.taxPolicy?.periods ? registrationAt(input.taxPolicy.periods, date) === true : true, businessUsePercent: "100", paymentMethod: guessMethod(col(r, "method")), notes: col(r, "notes"), description: col(r, "description"), receiptId: null, receiptSha256: null, refund, ...foreignFields,
    };
    const v = validateExpense(form, studio, input.todayLocal, input.categories, input.taxPolicy);
    if (!v.ok) return { ...row, kind: "expense", status: "error", reason: Object.values(v.errors).filter((x) => typeof x === "string").join(" "), expense: form };
    const sig = `e|${date}|${cents}|${vendor.toLowerCase()}`;
    const ref = base.receiptReference;
    const book = expensesByDate.get(date)?.find((x) => x.voidedAt === null && x.totalCents === cents && (near(x.vendor, vendor) || (ref !== null && x.receiptReference === ref)));
    const dupe = book ? `Already in your expenses (${categoryFor(book.categoryKey, input.categories).label}).` : seen.has(sig) ? "Repeats an earlier row in this file." : null;
    seen.add(sig);
    return { ...row, kind: "expense", status: dupe ? "duplicate" : "ready", reason: dupe, expense: form };
  });
  const totals = { ready: { count: 0, cents: 0 }, duplicate: { count: 0, cents: 0 }, covered_by_hone: { count: 0, cents: 0 }, needs_bank_amount: { count: 0, cents: 0 }, skipped: { count: 0, cents: 0 }, error: { count: 0, cents: 0 } };
  const otherCurrencies: Record<string, number> = {};
  for (const r of rows) {
    totals[r.status].count++; totals[r.status].cents += r.cents;
    if (r.status === "needs_bank_amount" && r.original) otherCurrencies[r.original.currency] = (otherCurrencies[r.original.currency] ?? 0) + r.original.cents;
  }
  const sourceCents = rows.reduce((a, r) => a + r.cents, 0);
  const balanced = Object.values(totals).reduce((a, t) => a + t.cents, 0) === sourceCents && Object.values(totals).reduce((a, t) => a + t.count, 0) === rows.length;
  return { rows, totals, sourceCents, otherCurrencies, balanced };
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
