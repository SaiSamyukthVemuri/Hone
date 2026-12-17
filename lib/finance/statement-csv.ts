import { csvCell } from "@/lib/csv";
import { CSV_COLUMNS, collectedFigures, FEE_NOT_RECORDED_COPY, feeBasisLabel, FEE_REASON_COPY, NOT_COMPLETED_COPY, UNKNOWN_REASON_COPY, toCsvRows, type StatementDocument } from "@/lib/finance/statement-document";
import { monthRange } from "@/lib/finance/statement-period";
import { offDocumentMoneyNotice } from "@/lib/finance/statement-directory";
import { FEE_ITEM_STATE_LABEL, VISIT_STATE_LABEL, balanceText } from "@/lib/finance/statement-screen";

export const STATEMENT_NOT_AN_INVOICE = "Statement (not an invoice)";

export const CSV_BOM = "﻿";

const MONEY_COLUMNS: ReadonlySet<string> = new Set(["fee_cents", "gross_collected_cents", "refunded_cents", "waived_cents", "owed_cents"]);

export function decimalAmount(cents: number | null): string {
  if (cents === null) return "";
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sign}${Math.trunc(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

export function scopeLabel(scope: StatementDocument["scope"]): string {
  switch (scope.kind) {
    case "month":
      return monthRange(scope.month).label;
    case "full_history":
      return "Full history";
    case "range":
      return `${scope.startLocal} to ${scope.endLocalInclusive}`;
    case "visits":
      return `${scope.appointmentIds.length} chosen ${scope.appointmentIds.length === 1 ? "visit" : "visits"}`;
  }
}

export function statementCsvFileName(scope: StatementDocument["scope"]): string {
  switch (scope.kind) {
    case "month":
      return `statement-${scope.month}.csv`;
    case "full_history":
      return "statement-full-history.csv";
    case "range":
      return `statement-${scope.startLocal}-to-${scope.endLocalInclusive}.csv`;
    case "visits":
      return "statement-chosen-visits.csv";
  }
}

export const STATEMENT_CSV_COLUMNS = [...CSV_COLUMNS.map((c) => (MONEY_COLUMNS.has(c) ? c.replace(/_cents$/, "") : c)), "currency"] as const;

export function statementCsvLines(doc: StatementDocument, offDocumentWithMoney = 0): string[][] {
  const currency = doc.currency.toUpperCase();
  const balance = balanceText(doc.balanceDue, decimalAmount);
  const balanceLine = balance.hint ? `${balance.text} ${balance.hint}` : balance.text;
  const notice = offDocumentMoneyNotice(offDocumentWithMoney);
  const collected = collectedFigures(doc);
  const header: string[][] = [
    [STATEMENT_NOT_AN_INVOICE],
    [doc.attribution],
    ["Studio", doc.identity.studioName],
    ["Client", doc.client.name],
    ["Selection", scopeLabel(doc.scope)],
    ["Prepared", doc.preparedOn],
    ["Currency", currency],
    ["Visits", String(doc.totals.visitCount)],
    ["Gross collected", decimalAmount(collected.grossCents)],
    ["Refunded", decimalAmount(collected.refundedCents)],
    ["Net collected", decimalAmount(collected.netCents)],
    ["Waived", decimalAmount(doc.totals.waivedCents)],
    ["Balance", balanceLine],
    ...(notice ? [["Note", notice]] : []),
    [],
    [...STATEMENT_CSV_COLUMNS],
  ];
  const [, ...records] = toCsvRows(doc);
  const col = (name: (typeof CSV_COLUMNS)[number]) => CSV_COLUMNS.indexOf(name);
  const nVisits = doc.visits.length;
  const nItems = doc.feeItems.length;
  const body = records.map((row, r) => {
    const cells = row.map((cell, i) => {
      if (MONEY_COLUMNS.has(CSV_COLUMNS[i])) return decimalAmount(typeof cell === "number" ? cell : null);
      return cell === null ? "" : String(cell);
    });
    if (r < nVisits) {
      const v = doc.visits[r];
      cells[col("row_type")] = "Visit";
      cells[col("state")] = VISIT_STATE_LABEL[v.state];
      cells[col("fee_state")] = feeBasisLabel(v.fee) ?? FEE_NOT_RECORDED_COPY;
      cells[col("reasons")] = v.reasons.map((x) => UNKNOWN_REASON_COPY[x]).join("; ");
    } else if (r < nVisits + nItems) {
      const f = doc.feeItems[r - nVisits];
      cells[col("row_type")] = FEE_REASON_COPY[f.reason];
      cells[col("state")] = FEE_ITEM_STATE_LABEL[f.state];
      cells[col("fee_state")] = feeBasisLabel(f.fee) ?? FEE_NOT_RECORDED_COPY;
    } else {
      cells[col("row_type")] = NOT_COMPLETED_COPY;
      cells[col("state")] = NOT_COMPLETED_COPY;
    }
    return [...cells, currency];
  });
  return [...header, ...body];
}

const MONEY_AT: ReadonlySet<number> = new Set(STATEMENT_CSV_COLUMNS.map((c, i) => (["fee", "gross_collected", "refunded", "waived", "owed"].includes(c) ? i : -1)).filter((i) => i >= 0));
const PURE_DECIMAL = /^-?\d+\.\d{2}$/;

export function statementCsvLine(cells: readonly string[], moneyAt: ReadonlySet<number> = new Set()): string {
  return cells.map((c, i) => (moneyAt.has(i) && PURE_DECIMAL.test(c) ? c : csvCell(c))).join(",");
}

export function statementCsv(doc: StatementDocument, offDocumentWithMoney = 0): string {
  const rows = statementCsvLines(doc, offDocumentWithMoney);
  const HEADER_ROWS = rows.findIndex((r) => r[0] === STATEMENT_CSV_COLUMNS[0]) + 1;
  return `${CSV_BOM}${rows.map((row, r) => statementCsvLine(row, r >= HEADER_ROWS ? MONEY_AT : new Set())).join("\n")}\n`;
}
