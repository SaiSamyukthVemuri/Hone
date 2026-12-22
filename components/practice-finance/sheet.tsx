"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";

import { Presence } from "@/components/motion/presence";
import { Button } from "@/components/ui/button";
import { money, shortDate } from "@/lib/practice-finance/format";
import type { DrillRow } from "@/lib/practice-finance/drill";

const FOCUSABLE = 'a[href],button:not([disabled]),textarea:not([disabled]),input:not([disabled]),select:not([disabled]),[tabindex]:not([tabindex="-1"])';

export function Sheet({ open, title, onClose, children, wide = false }: { open: boolean; title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const titleId = useId();
  const panel = useRef<HTMLDivElement>(null);
  const opener = useRef<Element | null>(null);
  useEffect(() => {
    if (!open) return;
    opener.current = document.activeElement;
    panel.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { onClose(); return; }
      if (e.key !== "Tab" || !panel.current) return;
      const f = Array.from(panel.current.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (f.length === 0) return;
      if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1]!.focus(); }
      else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0]!.focus(); }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      if (opener.current instanceof HTMLElement) opener.current.focus();
    };
  }, [open, onClose]);
  return (
    <Presence open={open} returnFocus={false}>
      <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
        <div aria-hidden="true" data-motion="backdrop" className="absolute inset-0 bg-black/40" />
        <div ref={panel} data-motion="sheet" role="dialog" aria-modal="true" aria-labelledby={titleId} className={`relative flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-2xl bg-surface shadow-xl sm:rounded-2xl ${wide ? "max-w-3xl" : "max-w-xl"}`}>
          <div className="flex items-center justify-between gap-3 border-b border-line px-5 py-3">
            <h2 id={titleId} className="text-lg font-semibold">{title}</h2>
            <Button size="sm" variant="quiet" onClick={onClose}>Close</Button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 pb-[calc(1.25rem+env(safe-area-inset-bottom))]">{children}</div>
        </div>
      </div>
    </Presence>
  );
}

export function DrillList({ rows, currency, total, onOpen }: { rows: readonly DrillRow[]; currency: string; total: number; onOpen?: (row: DrillRow) => void }) {
  const sum = rows.reduce((a, r) => a + r.cents, 0);
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-fg-muted">{rows.length} transaction{rows.length === 1 ? "" : "s"} adding up to {money(sum, currency)}{sum !== total ? ` (the figure shown is ${money(total, currency)})` : ""}.</p>
      {rows.length === 0 ? <p className="rounded-lg bg-surface-sunken px-4 py-6 text-center text-sm text-fg-muted">Nothing in this period.</p> : (
        <ul className="flex flex-col rounded-lg border border-line">
          {rows.map((r) => (
            <li key={r.id} className="border-t border-line first:border-t-0">
              <button type="button" disabled={!onOpen || !r.expense} onClick={() => onOpen?.(r)} className="flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-surface-sunken disabled:hover:bg-transparent">
                <span className="w-[92px] shrink-0 text-xs tabular-nums text-fg-muted">{shortDate(r.date)}</span>
                <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{r.title}</span><span className="block truncate text-xs text-fg-muted">{r.detail}</span></span>
                <span className="text-sm tabular-nums">{money(r.cents, currency)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
