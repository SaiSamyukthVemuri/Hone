export type PreparedMoney = {
  amountCents: unknown;
  currency: unknown;
};

export type ProviderMoney = {
  amount: unknown;
  currency: unknown;
};

export type ProviderMoneyMismatch =
  | "amount_mismatch"
  // The provider stated a different currency.
  | "currency_mismatch"
  // The provider stated no usable integer amount.
  | "amount_unreadable"
  // The provider stated no usable currency code.
  | "currency_unreadable"
  // The ROW itself is not usable. Columns are NOT NULL, so this is defensive:
  // a row that cannot say what it prepared cannot vouch for anything.
  | "prepared_unreadable";

export type ProviderMoneyVerdict =
  | { ok: true }
  | { ok: false; mismatches: ProviderMoneyMismatch[] };

const CURRENCY_CODE = /^[a-z]{3}$/;

function normalizeCurrency(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const code = raw.trim().toLowerCase();
  return CURRENCY_CODE.test(code) ? code : null;
}

function normalizeAmount(raw: unknown): number | null {
  return typeof raw === "number" && Number.isSafeInteger(raw) ? raw : null;
}

export function compareProviderMoney(
  prepared: PreparedMoney,
  provider: ProviderMoney,
): ProviderMoneyVerdict {
  const preparedAmount = normalizeAmount(prepared.amountCents);
  const preparedCurrency = normalizeCurrency(prepared.currency);
  if (preparedAmount === null || preparedCurrency === null) {
    return { ok: false, mismatches: ["prepared_unreadable"] };
  }

  const mismatches: ProviderMoneyMismatch[] = [];
  const providerAmount = normalizeAmount(provider.amount);
  const providerCurrency = normalizeCurrency(provider.currency);

  if (providerAmount === null) {
    mismatches.push("amount_unreadable");
  } else if (providerAmount !== preparedAmount) {
    mismatches.push("amount_mismatch");
  }
  if (providerCurrency === null) {
    mismatches.push("currency_unreadable");
  } else if (providerCurrency !== preparedCurrency) {
    mismatches.push("currency_mismatch");
  }

  return mismatches.length === 0 ? { ok: true } : { ok: false, mismatches };
}

export function providerMoneyMismatchDetails(
  prepared: PreparedMoney,
  provider: ProviderMoney,
  mismatches: ProviderMoneyMismatch[],
): Record<string, unknown> {
  const flat = (v: unknown): number | string | null =>
    typeof v === "number" ? v : typeof v === "string" ? v.slice(0, 16) : null;
  return {
    money_mismatches: mismatches,
    prepared_amount_cents: flat(prepared.amountCents),
    prepared_currency: flat(prepared.currency),
    provider_amount: flat(provider.amount),
    provider_currency: flat(provider.currency),
  };
}
