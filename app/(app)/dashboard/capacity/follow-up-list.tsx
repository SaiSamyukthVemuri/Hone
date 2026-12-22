"use client";

import Link from "next/link";
import { useId, useOptimistic, useRef, useState, useTransition } from "react";

import { PendingLink } from "@/components/pending-link";
import { Button, buttonClasses } from "@/components/ui/button";
import { INTERACTIVE_ROW, TEXT_LINK_FEEDBACK, cx } from "@/components/ui/control-base";
import { ErrorState } from "@/components/ui/feedback-state";
import { StatusPill, type StatusTone } from "@/components/ui/status-pill";
import { LATER_LABEL } from "@/lib/retention/follow-up-copy";
import type { LaterChoice } from "@/lib/retention/follow-up-model";

import { deferFollowUpAction, dismissFollowUpAction, restoreFollowUpAction } from "./follow-up-actions";

export type FollowUpItem = {
  clientId: string;
  name: string;
  label: string;
  tone: StatusTone;
  line: string;
  rebookHref: string | null;
  stamp: string;
};

const FAILED = {
  hide: "Could not save that. The client is still on the list. Try again.",
  restore: "Could not put them back. They are still hidden. Try again.",
} as const;
const CHOICES = Object.entries(LATER_LABEL) as Array<[LaterChoice, string]>;

type Done = { clientId: string; name: string; words: string };

export function FollowUpList({ items, mode }: { items: readonly FollowUpItem[]; mode: "act" | "view" | "hidden" }) {
  const [visible, hide] = useOptimistic(items, (rows, clientId: string) => rows.filter((r) => r.clientId !== clientId));
  const [, startTransition] = useTransition();
  const [done, setDone] = useState<Done | null>(null);
  const [failed, setFailed] = useState<keyof typeof FAILED | null>(null);
  const status = useRef<HTMLDivElement>(null);

  const run = (item: Pick<FollowUpItem, "clientId" | "name">, words: string | null, action: () => Promise<{ ok: boolean }>, kind: keyof typeof FAILED, undo: Done | null = null) => {
    setFailed(null);
    setDone(words === null ? null : { clientId: item.clientId, name: item.name, words });
    status.current?.focus();
    startTransition(async () => {
      if (words !== null) hide(item.clientId);
      const ok = await action().then((r) => r.ok, () => false);
      if (!ok) {
        startTransition(() => {
          setDone(undo);
          setFailed(kind);
        });
      }
    });
  };

  return (
    <div className="flex flex-col">
      <div ref={status} tabIndex={-1} role="status" data-testid="follow-up-status" className="outline-hidden">
        {done ? (
          <p className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-surface-sunken px-4 py-2 text-sm text-fg">
            <span className="min-w-0 [overflow-wrap:anywhere]">{done.name}: {done.words}</span>
            {mode === "act" ? (
              <Button variant="quiet" size="sm" onClick={() => run(done, null, () => restoreFollowUpAction(done.clientId), "restore", done)}>Undo</Button>
            ) : null}
          </p>
        ) : null}
      </div>
      {failed ? <ErrorState title={FAILED[failed]} className="mb-2" /> : null}
      <ul className="flex flex-col divide-y divide-line">
        {visible.map((item) => (
          <Row
            key={item.clientId}
            item={item}
            mode={mode}
            onLater={(choice) => run(item, `back in ${LATER_LABEL[choice]}`, () => deferFollowUpAction(item.clientId, item.stamp, choice), "hide")}
            onDismiss={() => run(item, "dismissed", () => dismissFollowUpAction(item.clientId, item.stamp), "hide")}
            onRestore={() => run(item, "back on the list", () => restoreFollowUpAction(item.clientId), "restore")}
          />
        ))}
      </ul>
    </div>
  );
}

function Row({ item, mode, onLater, onDismiss, onRestore }: { item: FollowUpItem; mode: "act" | "view" | "hidden"; onLater: (c: LaterChoice) => void; onDismiss: () => void; onRestore: () => void }) {
  const [choosing, setChoosing] = useState(false);
  const choices = useId();
  return (
    <li data-follow-up={item.clientId} className={cx("flex flex-col gap-2 py-3 lg:flex-row lg:items-center lg:justify-between lg:gap-4", INTERACTIVE_ROW)}>
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <Link href={`/clients/${item.clientId}`} className={cx("inline-flex min-h-11 min-w-0 items-center font-medium text-fg [overflow-wrap:anywhere] pointer-fine:min-h-0", TEXT_LINK_FEEDBACK)}>
            {item.name}
          </Link>
          <StatusPill tone={item.tone}>{item.label}</StatusPill>
        </div>
        <p className="text-sm text-fg-muted">{item.line}</p>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        {item.rebookHref ? (
          <PendingLink href={item.rebookHref} aria-label={`Rebook ${item.name}`} pendingLabel="Opening calendar…" className={buttonClasses({ size: "sm" })}>Rebook</PendingLink>
        ) : null}
        {mode === "act" ? (
          <>
            <Button variant="quiet" size="sm" aria-expanded={choosing} aria-controls={choices} aria-label={`Later: ${item.name}`} onClick={() => setChoosing(!choosing)}>Later</Button>
            <Button variant="quiet" size="sm" aria-label={`Dismiss ${item.name}`} onClick={onDismiss}>Dismiss</Button>
            <div id={choices} role="group" aria-label={`Bring ${item.name} back in`} hidden={!choosing} className={choosing ? "flex basis-full flex-wrap items-center gap-2 text-xs text-fg-muted lg:basis-auto" : undefined}>
              <span aria-hidden="true">Back in</span>
              {CHOICES.map(([choice, label]) => (
                <Button key={choice} size="sm" onClick={() => onLater(choice)}>{label}</Button>
              ))}
            </div>
          </>
        ) : null}
        {mode === "hidden" ? <Button size="sm" aria-label={`Put ${item.name} back on the list`} onClick={onRestore}>Put back</Button> : null}
      </div>
    </li>
  );
}
