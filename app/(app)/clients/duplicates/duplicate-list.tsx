"use client";

import { useOptimistic, useRef, useState, useTransition } from "react";

import { PendingLink } from "@/components/pending-link";
import { Button, buttonClasses } from "@/components/ui/button";
import { TEXT_LINK_FEEDBACK, cx } from "@/components/ui/control-base";
import { ErrorState } from "@/components/ui/feedback-state";
import { StatusPill, type StatusTone } from "@/components/ui/status-pill";
import type { ArchiveBlock, DetailRow, Match } from "@/lib/clients/duplicate-review";

import { keepSeparateAction, reviewAgainAction, type KeepSeparateResult } from "./actions";

type ArchiveCell = { href: string } | { block: ArchiveBlock };
export type DuplicateItem = {
  key: string;
  ids: [string, string];
  names: [string, string];
  added: [string, string];
  archive: [ArchiveCell, ArchiveCell] | null;
  archiveNote: string | null;
  label: string;
  tone: StatusTone;
  line: string;
  seen: string;
  rows: DetailRow[];
};

const FAILED = {
  keep: "Could not save that. The pair is still on the list. Try again.",
  again: "Could not put the pair back. It is still kept separate. Try again.",
  changed: "One of these records changed after you opened this page. Look at the list again before you decide.",
} as const;
type Failure = keyof typeof FAILED;
const MATCH: Record<Match, string> = { same: "Same", different: "Different", unknown: "Cannot compare" };

type Done = { item: DuplicateItem; words: string };

export function DuplicateList({ items, mode }: { items: readonly DuplicateItem[]; mode: "review" | "separate" | "view" }) {
  const [visible, hide] = useOptimistic(items, (rows, key: string) => rows.filter((r) => r.key !== key));
  const [, startTransition] = useTransition();
  const [done, setDone] = useState<Done | null>(null);
  const [failed, setFailed] = useState<Failure | null>(null);
  const status = useRef<HTMLDivElement>(null);

  const run = (item: DuplicateItem, words: string | null, action: () => Promise<KeepSeparateResult>, kind: Failure, undo: Done | null = null) => {
    setFailed(null);
    setDone(words === null ? null : { item, words });
    status.current?.focus();
    startTransition(async () => {
      if (words !== null) hide(item.key);
      const failure = await action().then((r): Failure | null => (r.ok ? null : r.code === "changed" ? "changed" : kind), () => kind);
      if (failure) {
        startTransition(() => {
          setDone(undo);
          setFailed(failure);
        });
      }
    });
  };

  return (
    <div className="flex flex-col">
      <div ref={status} tabIndex={-1} role="status" data-testid="duplicate-status" className="outline-hidden">
        {done ? (
          <p className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-surface-sunken px-4 py-2 text-sm text-fg">
            <span className="min-w-0 [overflow-wrap:anywhere]">{done.item.names.join(" and ")}: {done.words}</span>
            {mode === "review" ? (
              <Button variant="quiet" size="sm" onClick={() => run(done.item, null, () => reviewAgainAction(...done.item.ids), "again", done)}>Undo</Button>
            ) : null}
          </p>
        ) : null}
      </div>
      {failed ? <ErrorState title={FAILED[failed]} className="mb-2" /> : null}
      <ul className="flex flex-col divide-y divide-line">
        {visible.map((item) => (
          <li key={item.key} data-duplicate={item.key} className="flex flex-col gap-3 py-4 first:pt-0 last:pb-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <StatusPill tone={item.tone}>{item.label}</StatusPill>
              <p className="text-sm text-fg-muted">{item.line}</p>
            </div>
            <PairTable item={item} />
            {item.archiveNote ? <p className="text-sm text-fg-muted">{item.archiveNote}</p> : null}
            {mode === "review" ? (
              <Button size="sm" className="self-start" aria-label={`Keep ${item.names.join(" and ")} separate`} onClick={() => run(item, "kept separate", () => keepSeparateAction(...item.ids, item.seen), "keep")}>Keep separate</Button>
            ) : null}
            {mode === "separate" ? (
              <Button size="sm" className="self-start" aria-label={`Review ${item.names.join(" and ")} again`} onClick={() => run(item, "back on the list", () => reviewAgainAction(...item.ids), "again")}>Review again</Button>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

const CELL = "px-2 py-2 align-top [overflow-wrap:anywhere] first:pl-0 last:pr-0";
const SIDES = [0, 1] as const;

function PairTable({ item }: { item: DuplicateItem }) {
  return (
    <table className="w-full max-w-3xl table-fixed text-left text-sm">
      <caption className="sr-only">{item.names.join(" and ")}, side by side</caption>
      <colgroup>
        <col className="w-[28%]" />
        <col />
        <col />
      </colgroup>
      <thead>
        <tr>
          <td className={CELL} />
          {SIDES.map((s) => (
            <th key={s} scope="col" className={cx(CELL, "font-normal")}>
              <PendingLink href={`/clients/${item.ids[s]}`} pendingLabel="Opening record…" aria-label={`Open ${item.names[s]}, added ${item.added[s]}`} className={cx("inline-flex min-h-11 items-center font-medium text-fg underline underline-offset-4 pointer-fine:min-h-0", TEXT_LINK_FEEDBACK)}>
                {item.names[s]}
              </PendingLink>
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {item.rows.map((row) => (
          <tr key={row.label} className="border-t border-line">
            <th scope="row" className={cx(CELL, "font-normal text-fg-muted")}>
              {row.label}
              {row.match ? <span className={cx("block text-xs", row.match === "same" ? "font-semibold text-fg" : "text-fg-muted")}>{MATCH[row.match]}</span> : null}
            </th>
            {SIDES.map((s) => (
              <td key={s} className={cx(CELL, "text-fg")}>{row.values[s]}</td>
            ))}
          </tr>
        ))}
        {item.archive ? (
          <tr className="border-t border-line">
            <th scope="row" className={cx(CELL, "font-normal text-fg-muted")}>Not needed?</th>
            {item.archive.map((cell, s) => (
              <td key={s} className={CELL}>
                {"block" in cell ? (
                  <span className="text-fg-muted">{cell.block}</span>
                ) : (
                  <PendingLink href={cell.href} aria-label={`Archive ${item.names[s]}, added ${item.added[s]}`} className={buttonClasses({ size: "sm" })}>Archive</PendingLink>
                )}
              </td>
            ))}
          </tr>
        ) : null}
      </tbody>
    </table>
  );
}
