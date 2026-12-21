import { ALLOWED_UPLOAD_TYPES, MAX_UPLOAD_BYTES, safeFilename, sniffMediaType } from "@/lib/vendor/freshbos/file-storage";
import { normalizeReceipt, RECEIPT_INSTRUCTIONS, RECEIPT_JSON_SCHEMA, type ReceiptFields } from "@/lib/vendor/freshbos/receipt-normalize";

import type { ExpenseFormInput } from "./expense";

export { RECEIPT_INSTRUCTIONS, RECEIPT_JSON_SCHEMA };

export type ReceiptUploadCheck =
  | { ok: true; mediaType: string; extension: string; fileName: string }
  | { ok: false; reason: "too_large" | "empty" | "unsupported" };

export function checkReceiptUpload(bytes: Uint8Array, originalName: string): ReceiptUploadCheck {
  if (bytes.byteLength === 0) return { ok: false, reason: "empty" };
  if (bytes.byteLength > MAX_UPLOAD_BYTES) return { ok: false, reason: "too_large" };
  const mediaType = sniffMediaType(bytes);
  if (!mediaType || !(mediaType in ALLOWED_UPLOAD_TYPES)) return { ok: false, reason: "unsupported" };
  return { ok: true, mediaType, extension: (ALLOWED_UPLOAD_TYPES[mediaType] as string).replace(/^\./, ""), fileName: safeFilename(originalName) };
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as unknown as ArrayBuffer);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function receiptStorageKey(studioId: string, receiptId: string, extension: string): string {
  return `${studioId}/${receiptId}.${extension}`;
}

export type ReceiptReadResult =
  | { status: "read"; fields: ReceiptFields }
  | { status: "off" }
  | { status: "failed" };

export interface ReceiptReader {
  readonly name: string;
  read(input: { bytes: Uint8Array; mediaType: string }): Promise<ReceiptReadResult>;
}

// Security: reading is off by default; no receipt bytes leave Hone until a reader is approved.
export const disabledReceiptReader: ReceiptReader = {
  name: "off",
  async read() {
    return { status: "off" };
  },
};

export function fixtureReceiptReader(answers: Record<string, unknown>, keyOf: (bytes: Uint8Array) => string): ReceiptReader {
  return {
    name: "fixture",
    async read({ bytes }) {
      const raw = answers[keyOf(bytes)];
      if (raw === undefined) return { status: "failed" };
      return { status: "read", fields: normalizeReceipt(raw) };
    },
  };
}

export type ReceiptReview = {
  readonly form: ExpenseFormInput;
  readonly readFields: ReadonlyArray<keyof ExpenseFormInput>;
  readonly warnings: readonly string[];
};

export function reviewFromReceipt(
  fields: ReceiptFields,
  studioCurrency: string,
  base: ExpenseFormInput,
): ReceiptReview {
  const form: ExpenseFormInput = { ...base };
  const readFields: Array<keyof ExpenseFormInput> = [];
  const warnings: string[] = [];
  if (fields.vendor) { form.vendor = fields.vendor; readFields.push("vendor"); }
  if (fields.date) { form.incurredOn = fields.date; readFields.push("incurredOn"); }
  if (fields.total) { form.total = fields.total; readFields.push("total"); }
  if (fields.tax) { form.tax = fields.tax; readFields.push("tax"); }
  if (fields.currency && fields.currency !== studioCurrency.toUpperCase()) {
    warnings.push(`This receipt looks like ${fields.currency}, but the studio works in ${studioCurrency.toUpperCase()}. Enter the amount you were charged in ${studioCurrency.toUpperCase()}.`);
    form.total = base.total;
    form.tax = base.tax;
  }
  if (!fields.total) warnings.push("The total couldn't be read. Enter it from the receipt.");
  return { form, readFields, warnings };
}
