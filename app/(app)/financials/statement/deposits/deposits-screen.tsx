import { Suspense, type ReactNode } from "react";

import { PendingContainerLink, PendingLink } from "@/components/pending-link";
import { CONTROL_MIN_TOUCH, FOCUS_RING, cx } from "@/components/ui/control-base";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/feedback-state";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusPill, type StatusTone } from "@/components/ui/status-pill";
import { depositHref, depositsHref, type DepositHead } from "@/lib/billing/deposit";
import { loadDeposits, type DepositListRead } from "@/lib/billing/deposit-read";
import { formatStatementMoney } from "@/lib/finance/statement-money";
import { formatLocalDate } from "@/lib/finance/statement-document";
import type { YearMonth } from "@/lib/finance/statement-period";

import { StatementsTabs } from "../../statements/statements-chrome";

export const DEPOSITS_NOT_INCOME = "Deposits are not new income. Hone counts income when a client pays, never when Stripe sends the money to your bank.";

export const DEPOSIT_STATUS: Record<DepositHead["status"], { label: string; tone: StatusTone }> = {
  paid: { label: "Paid", tone: "success" },
  on_the_way: { label: "On the way", tone: "info" },
  failed: { label: "Refused by the bank", tone: "danger" },
  cancelled: { label: "Cancelled", tone: "neutral" },
};

export function depositDateLine(d: DepositHead): string {
  const day = formatLocalDate(d.arrivesOn);
  if (d.status === "on_the_way") return `Expected ${day}`;
  return d.status === "paid" ? `Arrived ${day}` : `Due ${day}`;
}

export function DepositsShell({ month, title, children }: { month: YearMonth; title: string; children: ReactNode }) {
  return (
    <div className="space-y-6">
      <header className="space-y-4">
        <p className="text-sm text-fg-muted">Business &nbsp;/&nbsp; Statements</p>
        <h1 className="text-[clamp(32px,4vw,46px)] font-bold leading-[1.07] tracking-[-2px] text-fg">{title}</h1>
        <StatementsTabs active="deposits" month={month} />
      </header>
      {children}
    </div>
  );
}

export function DepositsUnavailable({ reason, retryHref }: { reason: "not_connected" | "read_failed"; retryHref: string }) {
  if (reason === "not_connected") {
    return (
      <EmptyState
        title="Stripe is not connected."
        description="Deposits appear here once this studio takes card payments through Stripe."
        action={<PendingLink href="/settings/payments" className={cx("text-sm underline underline-offset-2", CONTROL_MIN_TOUCH, FOCUS_RING)}>Open payment settings</PendingLink>}
      />
    );
  }
  return <ErrorState title="Deposits could not be read from Stripe." description="No figure is shown, because it could be wrong. Nothing was changed." retry={{ href: retryHref }} />;
}

export function DepositsListView({ read, month, after }: { read: DepositListRead; month: YearMonth; after: string | null }) {
  if (read.access === "refused") return null;
  if (!read.ok) return <DepositsUnavailable reason={read.reason} retryHref={depositsHref(month, after)} />;
  const more = read.next !== null || after !== null;
  return (
    <section aria-label="Stripe deposits" className="max-w-3xl space-y-3">
      <p className="text-sm text-fg-muted">{DEPOSITS_NOT_INCOME}</p>
      {read.testMode ? <p className="text-sm text-fg"><StatusPill tone="neutral">Test mode</StatusPill> These are test deposits. No real money moved.</p> : null}
      {read.unreadable > 0 ? <p role="status" className="text-sm text-warning-fg">{read.unreadable === 1 ? "1 deposit on this page could not be read and is not listed." : `${read.unreadable} deposits on this page could not be read and are not listed.`}</p> : null}
      {read.deposits.length > 0 ? (
        <ul className="overflow-hidden rounded-xl border border-line bg-surface">
          {read.deposits.map((d) => (
            <li key={d.id} className="border-t border-line first:border-t-0">
              <PendingContainerLink href={depositHref(d.id, month)} className={cx("flex min-h-[60px] items-center justify-between gap-3 px-4 py-3 text-sm hover:bg-surface-sunken active:bg-line", FOCUS_RING)}>
                <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="font-medium text-fg">{depositDateLine(d)}</span>
                  <StatusPill tone={DEPOSIT_STATUS[d.status].tone}>{DEPOSIT_STATUS[d.status].label}</StatusPill>
                  {d.amountCents < 0 ? <span className="text-fg-muted">Taken from your bank</span> : null}
                </span>
                <span className="flex shrink-0 items-center gap-2 tabular-nums text-fg">
                  <span className="font-semibold">{formatStatementMoney(d.amountCents, d.currency)}</span>
                  <span aria-hidden="true" className="text-fg-muted">›</span>
                </span>
              </PendingContainerLink>
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState
          title={after ? "No older deposits." : read.unreadable > 0 ? "No deposit could be shown." : "No deposits yet."}
          description={after ? "You have reached the end." : "When Stripe sends card payments to your bank, each deposit appears here."}
        />
      )}
      {more ? (
        <nav aria-label="Deposit pages" className="flex justify-between text-sm">
          {after ? <PendingLink href={depositsHref(month)} className={cx("underline underline-offset-2", CONTROL_MIN_TOUCH, FOCUS_RING)}>Latest deposits</PendingLink> : <span />}
          {read.next ? <PendingLink href={depositsHref(month, read.next)} className={cx("underline underline-offset-2", CONTROL_MIN_TOUCH, FOCUS_RING)}>Older deposits</PendingLink> : null}
        </nav>
      ) : null}
    </section>
  );
}

export function DepositsListSkeleton() {
  return (
    <div role="status" className="max-w-3xl space-y-3">
      <span className="sr-only">Loading deposits</span>
      <Skeleton className="h-5 w-full max-w-md" />
      <div className="overflow-hidden rounded-xl border border-line bg-surface">
        {[0, 1, 2, 3, 4].map((i) => (
          <div key={i} className="flex min-h-[60px] items-center justify-between gap-3 border-t border-line px-4 first:border-t-0">
            <Skeleton className="h-4 w-40" />
            <Skeleton className="h-4 w-24" />
          </div>
        ))}
      </div>
    </div>
  );
}

async function DepositsList({ viewer, studioId, month, after }: { viewer: { role: string }; studioId: string; month: YearMonth; after: string | null }) {
  return <DepositsListView read={await loadDeposits(viewer, { id: studioId }, after)} month={month} after={after} />;
}

export function DepositsScreen({ viewer, studioId, month, after }: { viewer: { role: string }; studioId: string; month: YearMonth; after: string | null }) {
  return (
    <DepositsShell month={month} title="Deposits">
      <Suspense key={after ?? "latest"} fallback={<DepositsListSkeleton />}>
        <DepositsList viewer={{ role: viewer.role }} studioId={studioId} month={month} after={after} />
      </Suspense>
    </DepositsShell>
  );
}
