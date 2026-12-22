/**
 * @license MIT
 * Vendored from Freshbos (https://github.com/wesbos/freshbos) at commit 80e65030bbfa26f36030f5687bbed747009303db,
 * file src/client/pages/expense-export.tsx. MIT License, Copyright (c) 2026 Freshbos contributors.
 * See lib/vendor/freshbos/LICENSE. Changes from upstream: excerpt: the pure date-preset part (ExportPreset, EXPORT_PRESET_LABEL, exportRange), lines 7-70, verbatim; the React dialog is not copied.
 */
/* eslint-disable hone-comments/no-comments -- upstream source kept verbatim; see lib/vendor/freshbos/UPSTREAM.md */
export type ExportPreset =
  | "all"
  | "this-month"
  | "last-month"
  | "this-quarter"
  | "last-quarter"
  | "this-year"
  | "last-year"
  | "custom";

export const EXPORT_PRESET_LABEL: Record<ExportPreset, string> = {
  all: "All dates",
  "this-month": "This month",
  "last-month": "Last month",
  "this-quarter": "This quarter",
  "last-quarter": "Last quarter",
  "this-year": "This year",
  "last-year": "Last year",
  custom: "Custom range",
};

const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;
/** Last day of month m (1-12) of year y. */
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/** The date range a preset covers on `today` (YYYY-MM-DD); empty for All dates. */
export function exportRange(
  preset: ExportPreset,
  today: string,
  custom: { start?: string; end?: string } = {},
): { start?: string; end?: string } {
  const [y, m] = today.split("-").map(Number);
  const month = (yy: number, mm: number) => ({
    start: ymd(yy, mm, 1),
    end: ymd(yy, mm, lastDay(yy, mm)),
  });
  const quarter = (yy: number, q: number) => ({
    start: ymd(yy, q * 3 + 1, 1),
    end: ymd(yy, q * 3 + 3, lastDay(yy, q * 3 + 3)),
  });
  const q = Math.floor((m - 1) / 3);
  switch (preset) {
    case "all":
      return {};
    case "this-month":
      return month(y, m);
    case "last-month":
      return m === 1 ? month(y - 1, 12) : month(y, m - 1);
    case "this-quarter":
      return quarter(y, q);
    case "last-quarter":
      return q === 0 ? quarter(y - 1, 3) : quarter(y, q - 1);
    case "this-year":
      return { start: ymd(y, 1, 1), end: ymd(y, 12, 31) };
    case "last-year":
      return { start: ymd(y - 1, 1, 1), end: ymd(y - 1, 12, 31) };
    case "custom":
      return {
        ...(custom.start ? { start: custom.start } : {}),
        ...(custom.end ? { end: custom.end } : {}),
      };
  }
}
