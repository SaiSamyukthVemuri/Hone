export type ExpenseKind = "operating" | "equipment";

export type ExpenseCategory = {
  readonly key: string;
  readonly label: string;
  readonly kind: ExpenseKind;
};

export const DEFAULT_EXPENSE_CATEGORIES: readonly ExpenseCategory[] = [
  { key: "probes", label: "Probes and needles", kind: "operating" },
  { key: "disposables", label: "Disposable supplies", kind: "operating" },
  { key: "ppe", label: "Gloves and protective equipment", kind: "operating" },
  { key: "sterilization", label: "Sterilization and disinfectants", kind: "operating" },
  { key: "machines", label: "Treatment machines", kind: "equipment" },
  { key: "machine_maintenance", label: "Machine maintenance", kind: "operating" },
  { key: "furniture", label: "Treatment beds and furniture", kind: "equipment" },
  { key: "rent", label: "Studio rent", kind: "operating" },
  { key: "utilities", label: "Utilities", kind: "operating" },
  { key: "insurance", label: "Professional insurance", kind: "operating" },
  { key: "licensing", label: "Licensing and certifications", kind: "operating" },
  { key: "education", label: "Continuing education", kind: "operating" },
  { key: "marketing", label: "Marketing and advertising", kind: "operating" },
  { key: "software", label: "Software subscriptions", kind: "operating" },
  { key: "processing_fees", label: "Payment processing fees", kind: "operating" },
  { key: "professional_services", label: "Accounting and professional services", kind: "operating" },
  { key: "other", label: "Other", kind: "operating" },
];

const BY_KEY = new Map(DEFAULT_EXPENSE_CATEGORIES.map((c) => [c.key, c]));

export function categoryFor(key: string): ExpenseCategory {
  return BY_KEY.get(key) ?? { key, label: key, kind: "operating" };
}

export function isCategoryKey(key: string): boolean {
  return BY_KEY.has(key);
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
