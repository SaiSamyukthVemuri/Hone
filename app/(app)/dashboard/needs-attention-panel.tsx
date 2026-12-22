"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { PendingLink } from "@/components/pending-link";
import { useRouter } from "next/navigation";
import type {
  AttentionClient,
  AttentionItemKind,
  NeedsAttention,
} from "@/lib/dashboard/needs-attention-model";
import { cardHasReaction } from "@/lib/dashboard/attention-card";
import type { DashboardTodoItem } from "@/lib/dashboard/todo-model";
import { itemIdentity, studioIdentity, type DismissedRow } from "@/lib/dashboard/needs-attention-visibility";
import { formatMoney, parsePaymentCurrency } from "@/lib/billing/payment-jurisdiction";
import { FOCUS_RING, INTERACTIVE_ROW, PRESS_TRANSITION, cx } from "@/components/ui/control-base";
import { StatusPill, type StatusTone } from "@/components/ui/status-pill";
import { SuccessCheck } from "@/components/ui/success-check";
import { dismissAttentionAction, restoreAttentionAction } from "./attention-actions";

export const NEEDS_ATTENTION_COMPACT_COUNT = 6;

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

const BADGE: Record<AttentionItemKind, string> = {
  intake_review: "Intake",
  intake_incomplete: "Intake form",
  unfinished: "Not finished",
  charting: "Charting",
  chart_open: "Chart open",
  aftercare: "Aftercare",
  probe_lot: "Probe lot",
  record_details: "Record details",
  treatment_memory: "Reaction / watch",
  unpaid: "Unpaid",
};

const BADGE_TONE: Record<AttentionItemKind, StatusTone> = {
  intake_review: "warning",
  intake_incomplete: "warning",
  unfinished: "warning",
  charting: "warning",
  chart_open: "warning",
  aftercare: "warning",
  probe_lot: "warning",
  record_details: "neutral",
  treatment_memory: "neutral",
  unpaid: "warning",
};

export function hiddenCardsLabel(hiddenClients: number, hiddenReaction: number): string {
  const clients = `${hiddenClients} more ${hiddenClients === 1 ? "client" : "clients"}`;
  return hiddenReaction > 0
    ? `Show ${clients}, including ${hiddenReaction} reaction/watch`
    : `Show ${clients}`;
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
      className={`${ACTION_CLASS} disabled:cursor-not-allowed disabled:opacity-50`}
    >
      Dismiss
    </button>
  );
}

function unpaidLine(item: AttentionClient["items"][number]): string {
  if (item.balance?.kind !== "owed") return "Amount unavailable";
  const currency = parsePaymentCurrency(item.balance.currency.toLowerCase());
  return `Hone can see ${formatMoney(item.balance.outstandingCents, currency)} still owed`;
}

function ClientCard({ card, api }: { card: AttentionClient; api: DismissApi }) {
  return (
    <li
      data-attention-client={card.clientId}
      data-attention-tier={card.tier}
      className="flex min-w-0 flex-col gap-2 px-4 py-3"
    >
      <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
        <Link
          href={`/clients/${card.clientId}`}
          className="min-w-0 max-w-full break-words font-medium text-fg [overflow-wrap:anywhere] hover:underline"
        >
          {card.clientName}
        </Link>
        <span className="flex flex-wrap items-center gap-2 text-xs text-fg-muted">
          {card.sharesNameWithAnotherClient && (
            <span data-testid="needs-attention-same-name">Same name as another client</span>
          )}
          <span>{card.tier === "preparation" ? "Before visit" : "Follow-up"}</span>
          {card.items.length > 1 && <span>{card.items.length} items</span>}
        </span>
      </div>
      <ul className="flex flex-col gap-0.5">
        {card.items.map((item) => (
          <li
            key={item.id}
            data-attention-issue={item.kind}
            className={cx("-mx-2 flex flex-wrap items-start justify-between gap-2 rounded-lg px-2 py-1.5", INTERACTIVE_ROW)}
          >
            <div className="flex min-w-0 flex-1 basis-48 flex-col gap-0.5">
              <span className="flex flex-wrap items-center gap-2">
                <StatusPill tone={BADGE_TONE[item.kind]}>{BADGE[item.kind]}</StatusPill>
                <span className="min-w-0 break-words text-sm text-fg">
                  {item.label}
                </span>
              </span>
              {item.kind === "unpaid" && (
                <span data-testid="attention-unpaid-amount" className="break-words text-sm font-medium text-fg">
                  {unpaidLine(item)}
                </span>
              )}
              {item.detail && (
                <span className="break-words text-xs text-fg-muted">{item.detail}</span>
              )}
            </div>
            <span className="flex flex-wrap items-center gap-2">
              <PendingLink href={item.href} className={ACTION_CLASS}>
                {item.actionLabel}
              </PendingLink>
              <DismissButton api={api} identity={itemIdentity(item)} what={`${card.clientName}, ${item.label}`} />
            </span>
          </li>
        ))}
      </ul>
    </li>
  );
}

function StudioCard({ items, api }: { items: ReadonlyArray<DashboardTodoItem>; api: DismissApi }) {
  return (
    <li data-attention-studio className="flex flex-col gap-2 px-4 py-3">
      <span className="font-medium text-fg">Studio</span>
      <ul className="flex flex-col gap-0.5">
        {items.map((item) => (
          <li
            key={item.id}
            data-todo-id={item.id}
            data-todo-kind={item.kind}
            className={cx("-mx-2 flex flex-wrap items-start justify-between gap-2 rounded-lg px-2 py-1.5", INTERACTIVE_ROW)}
          >
            <div className="flex min-w-0 flex-1 basis-48 flex-col gap-0.5">
              <span className="break-words text-sm text-fg">
                {item.kind === "disinfectant_due" && (
                  <StatusPill tone={item.tone === "urgent" ? "danger" : "warning"} className="mr-2 align-middle">
                    {item.tone === "urgent" ? "Overdue" : "Due today"}
                  </StatusPill>
                )}
                <span className="font-medium text-fg">
                  {item.subject.label}
                </span>
                {" · "}
                {item.reason}
              </span>
              {item.detail && (
                <span className="break-words text-xs text-fg-muted">{item.detail}</span>
              )}
            </div>
            <span className="flex flex-wrap items-center gap-2">
              <PendingLink href={item.action.href} className={ACTION_CLASS}>
                {item.action.label}
              </PendingLink>
              <DismissButton api={api} identity={studioIdentity(item)} what={`${item.subject.label}, ${item.reason}`} />
            </span>
          </li>
        ))}
      </ul>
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
        className={`self-start ${ACTION_CLASS}`}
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
  needs: NeedsAttention;
  dismissed?: ReadonlyArray<DismissedRow>;
  isOwner?: boolean;
  dismissalsEnabled?: boolean;
  dismissalsUnavailable?: boolean;
  unpaid?: { windowDays: number | null; notReturned: number; unlisted: number } | null;
  unpaidAll?: boolean;
  unpaidHrefs?: { all: string; recent: string };
}) {
  const [expanded, setExpanded] = useState(false);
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
        Amounts are what Hone can see from recorded payments.{" "}
        {unpaid.unlisted > 0 && (
          <span data-testid="needs-attention-unpaid-unlisted">
            {unpaid.unlisted === 1 ? "1 finished visit has" : `${unpaid.unlisted} finished visits have`} no price or payment detail Hone can verify, so {unpaid.unlisted === 1 ? "it is" : "they are"} not listed.{" "}
          </span>
        )}
        {unpaid.notReturned > 0 && <span data-testid="needs-attention-unpaid-capped">Some older or additional ones are not shown, so this may not be everything. </span>}
        <Link href={unpaidAll ? unpaidHrefs.recent : unpaidHrefs.all} data-testid="needs-attention-unpaid-toggle" className="underline">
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
        sessions for missing client or operator details.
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

  if (needs.clients.length === 0 && needs.studioItems.length === 0) {
    const tail = (
      <>
        {errorNote}
        {unpaidNote}
        {dismissedView}
        {dismissalsNote}
      </>
    );
    if (needs.notReturnedCount > 0) {
      return (
        <div className="flex flex-col gap-2">
          {unavailableNote}
          <p data-testid="needs-attention-capped" className="text-sm text-fg-muted">
            Older items beyond this list are not included, so this may not be
            everything.
          </p>
          {windowNote}
          {tail}
        </div>
      );
    }
    if (unavailableNote) {
      return (
        <div className="flex flex-col gap-2">
          {unavailableNote}
          {windowNote}
          {tail}
        </div>
      );
    }
    return (
      <div className="flex flex-col gap-2">
        <p className="flex items-center gap-3 rounded-lg bg-success-surface px-4 py-4 text-sm text-success-fg">
          <SuccessCheck />
          <span>
            Nothing needs attention right now. Finished work drops off this list
            automatically.
          </span>
        </p>
        {windowNote}
        {tail}
      </div>
    );
  }

  const studioPresent = needs.studioItems.length > 0;
  const shownClients = expanded
    ? needs.clients
    : needs.clients.slice(0, NEEDS_ATTENTION_COMPACT_COUNT);
  const collapsedHidden = needs.clients.slice(NEEDS_ATTENTION_COMPACT_COUNT);
  const hiddenClients = collapsedHidden.length;
  const hiddenReaction = collapsedHidden.filter(cardHasReaction).length;
  const hasOverflow = hiddenClients > 0;

  return (
    <div className="flex flex-col gap-3">
      {unavailableNote}
      <ul
        id="needs-attention-list"
        tabIndex={hasOverflow ? 0 : undefined}
        aria-label="Clients needing attention"
        className={`-mx-3 flex flex-col divide-y divide-line border-y border-line sm:-mx-4 ${hasOverflow ? "h-[min(26rem,50dvh)] overflow-y-auto overscroll-contain [scrollbar-gutter:stable] [&>li]:shrink-0" : "max-h-[min(26rem,50dvh)] overflow-y-auto [&>li]:shrink-0"}`}
      >
        {shownClients.map((card) => (
          <ClientCard key={card.clientId} card={card} api={api} />
        ))}
        {studioPresent && <StudioCard items={needs.studioItems} api={api} />}
      </ul>
      {hasOverflow && (
        <button
          type="button"
          data-testid="needs-attention-toggle"
          aria-expanded={expanded}
          aria-controls="needs-attention-list"
          onClick={() => {
            if (expanded) document.getElementById("needs-attention-list")?.scroll(0, 0);
            setExpanded(!expanded);
          }}
          className={`self-start ${ACTION_CLASS}`}
        >
          {expanded ? "Show less" : hiddenCardsLabel(hiddenClients, hiddenReaction)}
        </button>
      )}
      {needs.notReturnedCount > 0 && (
        <p className="text-xs text-fg-muted">
          Older items beyond this list are not included.
        </p>
      )}
      {windowNote}
      {errorNote}
      {unpaidNote}
      {dismissedView}
      {dismissalsNote}
    </div>
  );
}
