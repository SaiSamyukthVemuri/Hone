"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import { shortDate } from "@/lib/practice-finance/format";

import type { PracticeFinanceApi } from "./api";
import { Notice } from "./bits";

const FILES = [
  ["Summary", "The period's totals and the accounting basis"],
  ["Profit and loss", "Month by month"],
  ["Expenses", "Every expense with category, tax and business use"],
  ["Receipts", "The original photo or PDF for each expense that has one"],
  ["Payments", "Every treatment payment and refund, matching Statements, without client names"],
  ["Tax summary", "Tax collected and tax paid on purchases, as recorded"],
] as const;

const OUTSTANDING_FILE = ["Outstanding", "Balances still owed today, by visit date and age, without client names"] as const;

export function ExportPanel({ api, start, end, includesOutstanding }: { api: PracticeFinanceApi; start: string; end: string; includesOutstanding: boolean }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  return (
    <div className="flex max-w-[640px] flex-col gap-4">
      <p className="text-sm">One file for your accountant covering <strong>{shortDate(start)} to {shortDate(end)}</strong>. Change the period above to cover a different stretch.</p>
      <ul className="flex flex-col rounded-lg border border-line">
        {[...FILES, ...(includesOutstanding ? [OUTSTANDING_FILE] : [])].map(([name, what]) => (
          <li key={name} className="flex flex-col border-t border-line px-4 py-2 first:border-t-0 sm:flex-row sm:justify-between sm:gap-4">
            <span className="text-sm font-medium">{name}</span>
            <span className="text-sm text-fg-muted">{what}</span>
          </li>
        ))}
      </ul>
      <p className="text-xs text-fg-muted">No treatment notes, photos or health details are ever included.</p>
      <div>
        <Button
          variant="primary"
          pending={busy}
          busyLabel="Preparing"
          onClick={async () => {
            setBusy(true);
            setMessage(null);
            const r = await api.exportForAccountant({ from: start, to: end });
            setBusy(false);
            setMessage(r.ok ? "Your export is downloading." : r.message ?? "The export couldn't be made. Try again.");
          }}
        >
          Export for accountant
        </Button>
      </div>
      {message ? <Notice>{message}</Notice> : null}
    </div>
  );
}
