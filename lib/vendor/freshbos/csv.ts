/**
 * @license MIT
 * Vendored from Freshbos (https://github.com/wesbos/freshbos) at commit 80e65030bbfa26f36030f5687bbed747009303db,
 * file src/client/lib/csv.ts. MIT License, Copyright (c) 2026 Freshbos contributors.
 * See lib/vendor/freshbos/LICENSE. Changes from upstream: none (verbatim).
 * Client-side CSV helpers used by list "Import" / "Export" actions.
 */
/* eslint-disable hone-comments/no-comments -- upstream source kept verbatim; see lib/vendor/freshbos/UPSTREAM.md */

/** Largest CSV we will parse in the browser (characters). Bigger files should go through a server import. */
export const MAX_CSV_CHARS = 10 * 1024 * 1024;

/**
 * Minimal CSV parser. Handles quoted fields, escaped quotes, \r\n / \n / \r line endings
 * and a leading UTF-8 byte-order mark (Excel adds one), which would otherwise end up in the first header name.
 */
export function parseCsv(
  input: string,
  opts: { maxChars?: number } = {},
): Array<Record<string, string>> {
  const maxChars = opts.maxChars ?? MAX_CSV_CHARS;
  if (input.length > maxChars) {
    throw new Error(`CSV file is too large (limit ${Math.round(maxChars / 1024 / 1024)} MB).`);
  }
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const rows: string[][] = [];
  let field = "";
  let row: string[] = [];
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else inQuotes = false;
      } else field += ch;
      continue;
    }
    if (ch === '"') inQuotes = true;
    else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      if (row.some((c) => c.trim() !== "")) rows.push(row);
      row = [];
    } else field += ch;
  }
  if (field !== "" || row.length) {
    row.push(field);
    if (row.some((c) => c.trim() !== "")) rows.push(row);
  }
  if (rows.length === 0) return [];
  const header = rows[0].map((h) => h.trim());
  return rows.slice(1).map((r) => {
    const obj: Record<string, string> = {};
    header.forEach((h, i) => {
      obj[h] = (r[i] ?? "").trim();
    });
    return obj;
  });
}

// Read a File object as text (Promise wrapper around FileReader). Rejects files over MAX_CSV_CHARS bytes.
export function readFileText(file: File, maxBytes = MAX_CSV_CHARS): Promise<string> {
  if (file.size > maxBytes) {
    return Promise.reject(
      new Error(`File is too large (limit ${Math.round(maxBytes / 1024 / 1024)} MB).`),
    );
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(file);
  });
}

const NUMERIC = /^[-+]?(\d[\d,]*)?(\.\d+)?$/;

/**
 * Encode one value as a CSV cell.
 * - Text starting with = + - @ tab or CR is prefixed with ' so spreadsheets don't run it as a formula (CSV injection).
 *   Plain numbers such as "-12.50" are left alone.
 * - Values containing a quote, comma, LF or CR are quoted.
 */
export function csvCell(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "number" || typeof v === "bigint") return String(v);
  let s = typeof v === "object" ? JSON.stringify(v) : String(v);
  if (/^[=+\-@\t\r]/.test(s) && !NUMERIC.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

/** Build CSV text. With no rows, the file holds just the header row (or is empty when no columns are known). */
export function toCsv(rows: Array<Record<string, unknown>>, columns?: string[]): string {
  const cols = columns ?? Array.from(new Set(rows.flatMap((r) => Object.keys(r))));
  const lines = [
    cols.map(csvCell).join(","),
    ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(",")),
  ];
  return cols.length === 0 && rows.length === 0 ? "" : lines.join("\r\n");
}

// Download rows as a CSV file. A UTF-8 BOM is prepended so Excel opens non-ASCII text correctly.
export function exportCsv(
  filename: string,
  rows: Array<Record<string, unknown>>,
  columns?: string[],
) {
  const csv = toCsv(rows, columns);
  const blob = new Blob(["﻿", csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename.endsWith(".csv") ? filename : `${filename}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
