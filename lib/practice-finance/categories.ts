export type ExpenseKind = "operating" | "equipment" | "deposit";

export type ExpenseCategory = {
  readonly key: string;
  readonly revision?: string;
  readonly label: string;
  readonly kind: ExpenseKind | "income";
  readonly consumable: boolean;
  readonly builtIn: boolean;
  readonly archived: boolean;
  readonly mergedInto: string | null;
};

export type CategorySet = readonly ExpenseCategory[];

const c = (key: string, label: string, kind: ExpenseKind = "operating", consumable = false): ExpenseCategory => ({ key, label, kind, consumable, builtIn: true, archived: false, mergedInto: null });

export const DEFAULT_EXPENSE_CATEGORIES: CategorySet = [
  c("insurance", "Insurance"),
  c("networking", "Networking"),
  c("rent", "Rent and Deposits"),
  c("refreshments", "Client Refreshments"),
  c("dues", "Membership Dues"),
  c("decor", "Studio Decor"),
  c("uniforms", "Uniforms"),
  c("supplies", "Supplies & Equipment"),
  c("platform_fees", "Platform Fees"),
  c("marketing", "Marketing & Ads"),
  c("travel", "Travel & Meals"),
  c("admin", "Administration"),
  c("software", "Software subscriptions"),
  c("probes", "Probes and needles", "operating", true),
  c("disposables", "Disposable supplies", "operating", true),
  c("ppe", "Gloves and protective equipment", "operating", true),
  c("sterilization", "Sterilization and disinfectants", "operating", true),
  c("machines", "Treatment machines", "equipment"),
  c("furniture", "Treatment beds and furniture", "equipment"),
  c("machine_maintenance", "Machine maintenance"),
  c("deposits", "Refundable deposits", "deposit"),
  c("utilities", "Utilities"),
  c("licensing", "Licensing and certifications"),
  c("education", "Continuing education"),
  c("processing_fees", "Payment processing fees"),
  c("professional_services", "Accounting and professional services"),
  c("other", "Other"),
];

export const INCOME_CATEGORIES = [
  { key: "electrolysis", label: "Electrolysis" },
  { key: "retail", label: "Retail" },
] as const;
export type IncomeCategoryKey = (typeof INCOME_CATEGORIES)[number]["key"];

export const DEFAULT_CATEGORIES: CategorySet = [
  ...DEFAULT_EXPENSE_CATEGORIES,
  ...INCOME_CATEGORIES.map(({ key, label }) => ({ ...c(key, label), kind: "income" as const })),
];

export function incomeChoices(set: CategorySet): CategorySet {
  const income = set.filter((x) => x.kind === "income");
  return (income.length ? income : DEFAULT_CATEGORIES.filter((x) => x.kind === "income"))
    .filter((x) => !x.archived && !x.mergedInto);
}

export function canCombine(a: ExpenseCategory, b: ExpenseCategory): boolean {
  const protectedKeys = ["processing_fees", "electrolysis"];
  return a.key !== b.key && a.kind === b.kind && a.consumable === b.consumable
    && !protectedKeys.includes(a.key) && !protectedKeys.includes(b.key);
}

export const KIND_LABEL: Record<ExpenseKind | "income", string> = {
  income: "Income outside Hone",
  operating: "Operating expense",
  equipment: "Equipment purchase",
  deposit: "Refundable deposit",
};

// Constraint: a merged category resolves to its target, so history keeps its key and reports follow the merge.
export function resolveCategory(key: string, set: CategorySet = DEFAULT_EXPENSE_CATEGORIES): ExpenseCategory {
  for (let i = set.length - 1; i >= 0; i--) {
    let cur = set[i]!;
    if (cur.key !== key) continue;
    if (!cur.mergedInto) return cur;

    const byKey = new Map(set.map((x) => [x.key, x]));
    const seen = new Set<string>();
    while (cur.mergedInto && !seen.has(cur.key)) {
      seen.add(cur.key);
      const next = byKey.get(cur.mergedInto);
      if (!next) break;
      cur = next;
    }
    return cur;
  }
  return DEFAULT_CATEGORIES.find((x) => x.key === key) ?? { key, label: key, kind: "operating", consumable: false, builtIn: false, archived: false, mergedInto: null };
}

export function categoryFor(key: string, set: CategorySet = DEFAULT_EXPENSE_CATEGORIES): ExpenseCategory {
  return resolveCategory(key, set);
}

export function isCategoryKey(key: string, set: CategorySet = DEFAULT_EXPENSE_CATEGORIES): boolean {
  const hit = set.find((x) => x.key === key);
  return !!hit && hit.kind !== "income" && !hit.archived && hit.mergedInto === null;
}

export function pickableCategories(set: CategorySet): CategorySet {
  return set.filter((x) => x.kind !== "income" && !x.archived && x.mergedInto === null);
}

export type CategoryChange = { ok: true; set: CategorySet; key?: string } | { ok: false; message: string };

function cleanLabel(label: string): string | null {
  const t = label.normalize("NFC").replace(/\s+/g, " ").trim();
  if (!t || t.length > 60 || /^[=+@\-]/.test(t)) return null;
  return t;
}

function slug(label: string, set: CategorySet): string {
  const base = `custom_${label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 32) || "category"}`;
  let key = base;
  for (let i = 2; set.some((x) => x.key === key); i++) key = `${base}_${i}`;
  return key;
}

const taken = (set: CategorySet, label: string, except?: string) => set.some((x) => x.key !== except && x.mergedInto === null && x.label.toLowerCase() === label.toLowerCase());

export function createCategory(set: CategorySet, label: string, kind: ExpenseKind | "income", consumable = false): CategoryChange {
  const l = cleanLabel(label);
  if (!l) return { ok: false, message: "Enter a name of up to 60 characters that starts with a letter or number." };
  if (taken(set, l)) return { ok: false, message: "A category with that name already exists. Choose it from the list." };
  const key = slug(l, set);
  if (consumable && kind !== "operating") return { ok: false, message: "Only operating expenses can be consumables." };
  return { ok: true, key, set: [...set, { key, label: l, kind, consumable, builtIn: false, archived: false, mergedInto: null }] };
}

export function renameCategory(set: CategorySet, key: string, label: string): CategoryChange {
  const l = cleanLabel(label);
  if (!l) return { ok: false, message: "Enter a name of up to 60 characters that starts with a letter or number." };
  if (!set.some((x) => x.key === key)) return { ok: false, message: "That category no longer exists." };
  if (taken(set, l, key)) return { ok: false, message: "Another category already has that name." };
  return { ok: true, set: set.map((x) => (x.key === key ? { ...x, label: l } : x)) };
}

export function setConsumable(set: CategorySet, key: string, consumable: boolean): CategoryChange {
  return { ok: true, set: set.map((x) => (x.key === key ? { ...x, consumable } : x)) };
}

export function moveCategory(set: CategorySet, key: string, by: -1 | 1): CategoryChange {
  const live = set.filter((x) => x.mergedInto === null);
  const i = live.findIndex((x) => x.key === key);
  const j = i + by;
  if (i < 0 || j < 0 || j >= live.length) return { ok: true, set };
  const order = live.slice();
  [order[i], order[j]] = [order[j]!, order[i]!];
  return { ok: true, set: [...order, ...set.filter((x) => x.mergedInto !== null)] };
}

export function archiveCategory(set: CategorySet, key: string, archived: boolean): CategoryChange {
  const hit = set.find((x) => x.key === key);
  if (!hit) return { ok: false, message: "That category no longer exists." };
  if (hit.mergedInto) return { ok: false, message: "This category was merged and can't be restored on its own." };
  if (archived && hit.key === "processing_fees") return { ok: false, message: "Payment processing fees stay available for Hone's own fees." };
  return { ok: true, set: set.map((x) => (x.key === key ? { ...x, archived } : x)) };
}

// Constraint: merging never edits expenses; only categories that report the same way can merge.
export function mergeCategory(set: CategorySet, from: string, into: string): CategoryChange {
  if (from === into) return { ok: false, message: "Choose a different category to merge into." };
  const a = set.find((x) => x.key === from);
  const b = set.find((x) => x.key === into);
  if (!a || !b || a.mergedInto || b.mergedInto || b.archived) return { ok: false, message: "Choose two current categories." };
  if (a.kind !== b.kind) return { ok: false, message: `${a.label} is a ${KIND_LABEL[a.kind].toLowerCase()} and ${b.label} is a ${KIND_LABEL[b.kind].toLowerCase()}. Only categories of the same kind can merge.` };
  if (!canCombine(a, b)) return { ok: false, message: "Only categories with matching accounting treatment can merge." };
  if (set.some((x) => x.mergedInto === from)) return { ok: false, message: "This category already contains merged history." };
  return { ok: true, set: set.map((x) => (x.key === from ? { ...x, mergedInto: into } : x)) };
}

export const PAYMENT_METHODS = [
  { key: "card", label: "Card" },
  { key: "debit", label: "Debit" },
  { key: "cash", label: "Cash" },
  { key: "e_transfer", label: "E-transfer" },
  { key: "bank", label: "Bank transfer or cheque" },
  { key: "other", label: "Other" },
] as const;
export type ExpensePaymentMethod = (typeof PAYMENT_METHODS)[number]["key"];

// Security: server re-checks the list; nothing is removed and kinds never change.
export function categorySetProblem(next: CategorySet, prev: CategorySet): string | null {
  if (!Array.isArray(next)) return "Invalid category list.";
  const keys = new Set<string>();
  const labels = new Set<string>();
  for (const c of next) {
    if (typeof c?.key !== "string" || !/^[a-z0-9_]{1,64}$/.test(c.key) || keys.has(c.key)) return "A category key isn't valid.";
    keys.add(c.key);
    if (typeof c.label !== "string" || cleanLabel(c.label) !== c.label) return `"${String(c.label).slice(0, 60)}" isn't a valid name.`;
    if (!["operating", "equipment", "deposit", "income"].includes(c.kind) || typeof c.consumable !== "boolean" || typeof c.archived !== "boolean") return "A category setting isn't valid.";
    const builtIn = DEFAULT_CATEGORIES.find((d) => d.key === c.key);
    if (builtIn && builtIn.kind !== c.kind) return `${builtIn.label} keeps its accounting group.`;
    const before = prev.find((p) => p.key === c.key);
    if (before?.revision !== c.revision) return "Categories changed in another tab. Reload before saving.";
    if (!builtIn && !before && !/^custom_[a-z0-9_]+$/.test(c.key)) return "Invalid custom category key.";
    if ((c.consumable && c.kind !== "operating") || (c.key === "processing_fees" && (c.archived || c.consumable))) return "Invalid accounting treatment.";
    if (before && before.kind !== c.kind) return `${before.label} keeps its accounting group, so its history stays classified the same way.`;
    if (before?.mergedInto && before.mergedInto !== c.mergedInto) return "A merge can't be undone or moved.";
    if (c.mergedInto === null) {
      if (labels.has(c.label.toLowerCase())) return `Two categories are called ${c.label}.`;
      labels.add(c.label.toLowerCase());
    }
  }
  for (const p of prev) if (!keys.has(p.key)) return "Categories can be archived or merged, not deleted.";
  for (const c of next) {
    if (c.mergedInto === null) continue;
    const t = next.find((x) => x.key === c.mergedInto);
    if (!t || t.mergedInto !== null || !canCombine(c, t) || (t.archived && !prev.find((p) => p.key === c.key)?.mergedInto)) return `${c.label} can't merge that way.`;
    const before = prev.find((p) => p.key === c.key);
    if (before?.mergedInto && before.mergedInto !== c.mergedInto) return "A merge can't be undone or moved.";
  }
  return null;
}
