"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { PendingLink } from "@/components/pending-link";
import { useRouter } from "next/navigation";
import type { AttentionClient, NeedsAttention } from "@/lib/dashboard/needs-attention-model";
import { directoryHref } from "@/lib/clients/directory-query";
import { cardHasReaction } from "@/lib/dashboard/attention-card";
import type { DashboardTodoItem } from "@/lib/dashboard/todo-model";
import { itemIdentity, studioIdentity, type DismissedRow } from "@/lib/dashboard/needs-attention-visibility";
import { buttonClasses } from "@/components/ui/button";
import { FOCUS_RING, PRESS_TRANSITION, cx } from "@/components/ui/control-base";
import { StatusPill } from "@/components/ui/status-pill";
import { SuccessCheck } from "@/components/ui/success-check";
import { dismissAttentionAction, restoreAttentionAction } from "./attention-actions";

export const NEEDS_ATTENTION_COMPACT_COUNT = 4;
export const DISINFECTANT_COMPACT_COUNT = 5;

function joinChecks(checks: ReadonlyArray<string>): string {
  if (checks.length <= 1) return checks.join("");
  return `${checks.slice(0, -1).join(", ")} and ${checks[checks.length - 1]}`;
}

const ACTION_CLASS = cx(
  "inline-flex min-h-[44px] shrink-0 items-center rounded-md border border-line bg-surface px-3 text-xs font-medium text-fg pointer-fine:min-h-8",
  "hover:border-line-strong hover:bg-surface-sunken active:bg-line",
  FOCUS_RING,
  PRESS_TRANSITION,
);

const QUIET_CLASS = buttonClasses({ variant: "quiet", size: "sm" });
const NAME_LINK = cx("rounded-sm hover:underline pointer-coarse:-my-2.5 pointer-coarse:inline-block pointer-coarse:py-2.5", FOCUS_RING);

export function moreCardsLabel(hidden: number, beforeVisit: number): string {
  const clients = `${hidden} more ${hidden === 1 ? "client" : "clients"}`;
  return beforeVisit > 0 ? `Show ${clients}, ${beforeVisit} before a visit` : `Show ${clients}`;
}

type DismissApi = { enabled: boolean; busy: boolean; error: string | null; dismiss: (key: string, token: string) => void };

function DismissButton({ api, identity, what }: { api: DismissApi; identity: { itemKey: string; instanceToken: string } | null; what: string }) {
  if (!api.enabled || identity === null) return null;
  return (
    <button
      type="button"
      data-testid="attention-dismiss"
      aria-label={`Dismiss reminder: ${what}`}
      disabled={api.busy}
      onClick={() => api.dismiss(identity.itemKey, identity.instanceToken)}
      className={QUIET_CLASS}
    >
      Dismiss
    </button>
  );
}

function ClientCard({ card, api }: { card: AttentionClient; api: DismissApi }) {
  return (
    <li data-attention-client={card.clientId} data-attention-tier={card.tier} className="min-w-0 px-4 py-3">
      <ul className="flex flex-col gap-3">
        {card.items.map((item, place) => (
          <li key={item.id} data-attention-issue={item.kind} className="flex min-w-0 flex-wrap items-end justify-between gap-2">
            <div className="flex min-w-0 flex-1 basis-48 flex-col gap-0.5">
              {place === 0 && (
                <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                  <Link prefetch={false} href={`/clients/${card.clientId}`} className={cx("min-w-0 max-w-full break-words font-medium text-fg [overflow-wrap:anywhere]", NAME_LINK)}>
                    {card.clientName}
                  </Link>
                  {card.tier === "preparation" && <StatusPill tone="warning">Before visit</StatusPill>}
                  {card.sharesNameWithAnotherClient && (
                    <span data-testid="needs-attention-same-name" className="text-xs text-fg-muted">Same name as another client</span>
                  )}
                </span>
              )}
              <span className="min-w-0 break-words text-sm text-fg">
                {item.label}
              </span>
              {item.detail && (
                <span className="break-words text-sm text-fg-muted">{item.detail}</span>
              )}
            </div>
            <span className="flex flex-wrap items-center gap-1">
              <DismissButton api={api} identity={itemIdentity(item)} what={`${card.clientName}, ${item.label}`} />
              <PendingLink prefetch={false} href={item.href} className={ACTION_CLASS}>
                {item.actionLabel}
              </PendingLink>
            </span>
          </li>
        ))}
      </ul>
    </li>
  );
}

function StudioCard({ items, api }: { items: ReadonlyArray<DashboardTodoItem>; api: DismissApi }) {
  const [allBatches, setAllBatches] = useState(false);
  const later = new Set(items.filter((item) => item.kind === "disinfectant_due").slice(DISINFECTANT_COMPACT_COUNT));
  return (
    <li data-attention-studio className="px-4 py-3">
      <ul className="flex flex-col gap-3">
        {items.filter((item) => allBatches || !later.has(item)).map((item) => (
          <li key={item.id} data-todo-id={item.id} data-todo-kind={item.kind} className="flex min-w-0 flex-wrap items-end justify-between gap-2">
            <div className="flex min-w-0 flex-1 basis-48 flex-col gap-0.5 break-words text-sm text-fg">
              <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <span className="min-w-0 text-base font-medium">{item.subject.label}</span>
                {item.status && <StatusPill tone={item.status.tone}>{item.status.label}</StatusPill>}
              </span>
              <span>{item.reason}</span>
              {item.detail && <span className="text-fg-muted">{item.detail}</span>}
            </div>
            <span className="flex flex-wrap items-center gap-1">
              <DismissButton api={api} identity={studioIdentity(item)} what={`${item.subject.label}, ${item.reason}`} />
              <PendingLink href={item.action.href} className={ACTION_CLASS}>
                {item.action.label}
              </PendingLink>
            </span>
          </li>
        ))}
      </ul>
      {later.size > 0 && (
        <button
          type="button"
          data-testid="attention-more-disinfectants"
          aria-expanded={allBatches}
          onClick={() => setAllBatches((v) => !v)}
          className={buttonClasses({ variant: "quiet", size: "sm", className: "-ml-3 mt-2" })}
        >
          {allBatches ? "Show fewer disinfectant batches" : `Show ${later.size} more disinfectant ${later.size === 1 ? "batch" : "batches"}`}
        </button>
      )}
    </li>
  );
}

function DismissedView({ rows, isOwner, restore, busy }: { rows: ReadonlyArray<DismissedRow>; isOwner: boolean; restore: (key: string) => void; busy: boolean }) {
  const [open, setOpen] = useState(false);
  if (rows.length === 0) return null;
  return (
    <div data-testid="attention-dismissed" className="flex flex-col gap-2">
      <button
        type="button"
        data-testid="attention-dismissed-toggle"
        aria-expanded={open}
        aria-controls="attention-dismissed-list"
        onClick={() => setOpen((v) => !v)}
        className={buttonClasses({ variant: "quiet", size: "sm", className: "-ml-3 self-start" })}
      >
        {open ? "Hide dismissed" : `Dismissed (${rows.length})`}
      </button>
      {open && (
        <ul id="attention-dismissed-list" className="flex flex-col divide-y divide-line rounded-lg border border-line">
          <li className="px-4 py-2 text-xs text-fg-muted">
            Dismissing only hides a reminder for you. It does not change anything that is owed, paid or set up.
          </li>
          {rows.map((r) => (
            <li key={r.itemKey} data-dismissed-key={r.itemKey} className="flex flex-wrap items-start justify-between gap-2 px-4 py-3">
              <div className="flex min-w-0 flex-1 basis-48 flex-col gap-0.5">
                <span className="break-words text-sm font-medium text-fg [overflow-wrap:anywhere]">{r.who}</span>
                <span className="break-words text-sm text-fg">{r.label}</span>
              </div>
              <span className="flex flex-wrap items-center gap-2">
                <PendingLink href={r.href} className={ACTION_CLASS}>
                  {r.actionLabel}
                </PendingLink>
                {isOwner && (
                  <button type="button" data-testid="attention-restore" disabled={busy} onClick={() => restore(r.itemKey)} className={`${ACTION_CLASS} disabled:cursor-not-allowed disabled:opacity-50`}>
                    Restore
                  </button>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function NeedsAttentionPanel({
  needs,
  dismissed = [],
  isOwner = false,
  dismissalsEnabled = false,
  dismissalsUnavailable = false,
  unpaid = null,
  unpaidAll = false,
  unpaidHrefs = { all: "?unpaid=all", recent: "?" },
}: {
  needs: Pick<NeedsAttention, "clients" | "studioItems" | "unavailableChecks" | "detailsWindow" | "notReturnedCount">;
  dismissed?: ReadonlyArray<DismissedRow>;
  isOwner?: boolean;
  dismissalsEnabled?: boolean;
  dismissalsUnavailable?: boolean;
  unpaid?: { windowDays: number | null; notReturned: number; unlisted: number } | null;
  unpaidAll?: boolean;
  unpaidHrefs?: { all: string; recent: string };
}) {
  const [expanded, setExpanded] = useState(unpaidAll);
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [actionError, setActionError] = useState<string | null>(null);
  const run = (fn: () => Promise<{ ok: boolean }>) => {
    setActionError(null);
    startTransition(async () => {
      const r = await fn();
      if (r.ok) router.refresh();
      else setActionError("Could not update that reminder. Nothing was changed. Try again.");
    });
  };
  const api: DismissApi = {
    enabled: isOwner && dismissalsEnabled && !dismissalsUnavailable,
    busy: pending,
    error: actionError,
    dismiss: (key, token) => run(() => dismissAttentionAction(key, token)),
  };
  const restore = (key: string) => run(() => restoreAttentionAction(key));
  const dismissedView = isOwner && dismissalsEnabled ? <DismissedView rows={dismissed} isOwner={!dismissalsUnavailable} restore={restore} busy={pending} /> : null;
  const unpaidNote =
    isOwner && unpaid ? (
      <p data-testid="needs-attention-unpaid-window" className="text-xs text-fg-muted">
        {unpaid.windowDays === null
          ? "Unpaid appointments: all finished appointments with a balance."
          : `Unpaid appointments: finished in the last ${unpaid.windowDays} days.`}{" "}
        {unpaid.unlisted > 0 && (
          <span data-testid="needs-attention-unpaid-unlisted">
            {unpaid.unlisted === 1 ? "1 finished visit has" : `${unpaid.unlisted} finished visits have`} no price or payment detail Hone can verify, so {unpaid.unlisted === 1 ? "it is" : "they are"} not listed.{" "}
          </span>
        )}
        {unpaid.notReturned > 0 && <span data-testid="needs-attention-unpaid-capped">Some older or additional ones are not shown, so this may not be everything. </span>}
        <Link href={unpaidAll ? unpaidHrefs.recent : unpaidHrefs.all} data-testid="needs-attention-unpaid-toggle" className="inline-flex items-center underline pointer-coarse:min-h-11">
          {unpaidAll ? "Show last 90 days only" : "Show all outstanding"}
        </Link>
      </p>
    ) : null;
  const errorNote = actionError ? (
    <p role="alert" data-testid="attention-action-error" className="text-sm text-fg">
      {actionError}
    </p>
  ) : null;
  const dismissalsNote = isOwner && dismissalsEnabled && dismissalsUnavailable ? (
    <p data-testid="attention-dismissals-unavailable" className="text-xs text-fg-muted">
      Could not read your dismissed reminders just now, so every reminder is shown and Dismiss is off. Reload to try again.
    </p>
  ) : null;

  const windowNote =
    needs.detailsWindow !== null ? (
      <p data-testid="needs-attention-window" className="text-xs text-fg-muted">
        Checks the studio&apos;s most recent {needs.detailsWindow} charted
        sessions for missing client details, practitioner or treatment area.
      </p>
    ) : null;

  const unavailableNote =
    needs.unavailableChecks.length > 0 ? (
      <p
        role="status"
        data-testid="needs-attention-unavailable"
        className="rounded-lg bg-warning-surface px-3 py-2 text-sm text-warning-fg"
      >
        Could not check {joinChecks(needs.unavailableChecks)} just now, so
        this list may be incomplete. Reload to try again.
      </p>
    ) : null;

  const nothingListed = needs.clients.length === 0 && needs.studioItems.length === 0;
  const waiting = needs.clients.filter((card, place) => place >= NEEDS_ATTENTION_COMPACT_COUNT && !cardHasReaction(card));
  const listed = expanded ? needs.clients : needs.clients.filter((card) => !waiting.includes(card));
  const olderNote = needs.notReturnedCount > 0 && !nothingListed;
  const intakesToReview = needs.clients.filter((card) => card.items.some((item) => item.kind === "intake_review")).length;
  const hasNotes = olderNote || windowNote !== null || unpaidNote !== null || (dismissedView !== null && dismissed.length > 0);

  return (
    <div className="flex flex-col gap-3 lg:first:[&>ul:first-child]:-mt-4 lg:first:[&>ul:first-child]:border-t-0">
      {unavailableNote}
      {errorNote}
      {dismissalsNote}
      {!nothingListed ? (
        <ul
          id="needs-attention-list"
          aria-label="Clients needing attention"
          className="-mx-4 flex flex-col divide-y divide-line border-y border-line"
        >
          {listed.map((card) => (
            <ClientCard key={card.clientId} card={card} api={api} />
          ))}
          {needs.studioItems.length > 0 && <StudioCard items={needs.studioItems} api={api} />}
        </ul>
      ) : needs.notReturnedCount > 0 ? (
        <p data-testid="needs-attention-capped" className="text-sm text-fg-muted">
          Older items beyond this list are not included, so this may not be everything.
        </p>
      ) : !unavailableNote && (
        <p className="flex items-center gap-3 rounded-lg bg-success-surface px-4 py-4 text-sm text-success-fg">
          <SuccessCheck />
          <span>Nothing needs attention right now.</span>
        </p>
      )}
      {intakesToReview > 1 && (
        <PendingLink href={directoryHref({ view: "active", filters: ["intake_review"] })} pendingLabel="Opening clients…" className={cx(ACTION_CLASS, "self-start")}>
          Review intakes
        </PendingLink>
      )}
      {(waiting.length > 0 || hasNotes) && (
        <button
          type="button"
          data-testid="needs-attention-toggle"
          aria-expanded={expanded}
          onClick={(event) => {
            const toggle = event.currentTarget;
            setExpanded(!expanded);
            if (expanded) requestAnimationFrame(() => toggle.scrollIntoView({ block: "center" }));
          }}
          className={buttonClasses({ variant: "quiet", size: "sm", className: "-ml-3 self-start" })}
        >
          {expanded ? "Show less" : waiting.length > 0 ? moreCardsLabel(waiting.length, waiting.filter((card) => card.tier === "preparation").length) : "About this list"}
        </button>
      )}
      {expanded && hasNotes && (
        <div data-testid="needs-attention-notes" className="flex flex-col gap-2">
          {olderNote && (
            <p className="text-xs text-fg-muted">
              Older items beyond this list are not included.
            </p>
          )}
          {windowNote}
          {unpaidNote}
          {dismissedView}
        </div>
      )}
    </div>
  );
}
