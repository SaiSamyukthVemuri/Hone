/**
 * @license MIT
 * Vendored from Freshbos (https://github.com/wesbos/freshbos) at commit 80e65030bbfa26f36030f5687bbed747009303db,
 * file src/server/ai/receipt-scan.ts. MIT License, Copyright (c) 2026 Freshbos contributors.
 * See lib/vendor/freshbos/LICENSE. Changes from upstream: excerpt of the provider-independent parts
 * (ReceiptFields, isRecord, str, INSTRUCTIONS, RECEIPT_JSON_SCHEMA, amountOf, dateOf, normalizeReceipt), verbatim
 * except: INSTRUCTIONS is exported as RECEIPT_INSTRUCTIONS, RECEIPT_JSON_SCHEMA is exported, the money import
 * path points at ./money, and the TanStack AI / Workers AI / zod provider layer is not copied (Hone supplies its
 * own reader adapter, lib/practice-finance/receipt-capture.ts).
 */
/* eslint-disable hone-comments/no-comments -- upstream source kept verbatim; see lib/vendor/freshbos/UPSTREAM.md */
import { normalizeMoney, parseLocalizedAmount, sumMoney } from "./money";

/** What was read off the receipt. Every field is null when the model couldn't read it. */
export type ReceiptFields = {
  vendor: string | null;
  /** YYYY-MM-DD */
  date: string | null;
  /** The total paid, tax included, as a 2-decimal string. */
  total: string | null;
  /** Total tax on the receipt, as a 2-decimal string. */
  tax: string | null;
  /** The tax's name on the receipt ("VAT", "GST", "Sales tax"), when printed. */
  taxName: string | null;
  /** ISO 4217 code, e.g. "USD". */
  currency: string | null;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export const RECEIPT_INSTRUCTIONS = [
  "You read receipts and invoices for a small business's expense tracking.",
  "Extract these fields from the receipt and answer with JSON only:",
  '- "vendor": the merchant or business that issued the receipt (its trading name, not the customer).',
  '- "date": the purchase date as YYYY-MM-DD.',
  '- "total": the final total paid, including tax and tip, as a number without currency symbols.',
  '- "tax": the total tax charged (sum of all tax lines) as a number, or null if none is shown.',
  '- "taxName": the tax label printed on the receipt (for example "VAT", "GST", "HST", "Sales tax"), or null.',
  '- "currency": the ISO 4217 currency code (for example "USD", "EUR", "CAD"), inferred from symbols and the address if it is not printed.',
  "Use null for anything you can't read. Never guess a total.",
].join("\n");

/** JSON Schema for the answer (Workers AI JSON mode). */
export const RECEIPT_JSON_SCHEMA = {
  type: "object",
  properties: {
    vendor: { type: ["string", "null"] },
    date: { type: ["string", "null"] },
    total: { type: ["number", "string", "null"] },
    tax: { type: ["number", "string", "null"] },
    taxName: { type: ["string", "null"] },
    currency: { type: ["string", "null"] },
  },
  required: ["vendor", "date", "total", "tax", "taxName", "currency"],
};

function amountOf(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  const text = typeof value === "number" ? String(value) : str(value);
  const parsed =
    parseLocalizedAmount(text, "en-US") ??
    parseLocalizedAmount(text, "de-DE") ??
    parseLocalizedAmount(text, "fr-FR");
  if (parsed === null) return null;
  const n = Number(parsed);
  if (!Number.isFinite(n) || n < 0 || n >= 1e9) return null;
  return normalizeMoney(parsed);
}

function dateOf(value: unknown): string | null {
  const text = str(value);
  const m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(text);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d)
    return null;
  if (y < 1990 || date.getTime() > Date.now() + 2 * 86_400_000) return null;
  return date.toISOString().slice(0, 10);
}

/** Cleans whatever the model answered into `ReceiptFields`: bad values become null, never errors. */
export function normalizeReceipt(raw: unknown): ReceiptFields {
  const r = isRecord(raw) ? raw : {};
  const vendor =
    str(r.vendor ?? r.merchant)
      .replaceAll(/\s+/g, " ")
      .slice(0, 200) || null;
  let total = amountOf(r.total ?? r.amount);
  const tax = amountOf(r.tax ?? r.taxAmount);
  const subtotal = amountOf(r.subtotal);
  if (total === null && subtotal !== null) total = sumMoney([subtotal, tax ?? "0"]);
  if (total !== null && Number(total) === 0) total = null;
  const currency = str(r.currency ?? r.currencyCode).toUpperCase();
  return {
    vendor,
    date: dateOf(r.date),
    total,
    // A tax larger than the total is a misread.
    tax: tax !== null && total !== null && Number(tax) >= Number(total) ? null : tax,
    taxName: str(r.taxName).slice(0, 100) || null,
    currency: /^[A-Z]{3}$/.test(currency) ? currency : null,
  };
}
