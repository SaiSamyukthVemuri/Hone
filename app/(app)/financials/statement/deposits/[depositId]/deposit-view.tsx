import type { ReactNode } from "react";

import { PendingLink } from "@/components/pending-link";
import { CONTROL_MIN_TOUCH, FOCUS_RING, cx } from "@/components/ui/control-base";
import { DataDot } from "@/components/ui/data-dot";
import type { DataTone } from "@/components/ui/data-tone";
import { EmptyState } from "@/components/ui/empty-state";
import { Explain } from "@/components/ui/explain";
import { ErrorState, SuccessState } from "@/components/ui/feedback-state";
import { Panel } from "@/components/ui/panel";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusPill } from "@/components/ui/status-pill";
import { SuccessCheck } from "@/components/ui/success-check";
import {
  depositEntryLabel,
  depositHref,
  depositVerdict,
  depositsHref,
  type DepositEntry,
  type DepositExplanation,
  type DepositGap,
  type DepositGroup,
  type DepositHead,
  type HoneCheck,
  type HoneIssue,
  type HoneNote,
} from "@/lib/billing/deposit";
import type { DepositRead } from "@/lib/billing/deposit-read";
import { currencyLabel, type PaymentCurrency } from "@/lib/billing/payment-jurisdiction";
import { localDateString } from "@/lib/booking/tz";
import { formatLocalDate } from "@/lib/finance/statement-document";
import { formatStatementMoney, splitCurrency } from "@/lib/finance/statement-money";
import { slicePage } from "@/lib/finance/statement-paging";
import type { YearMonth } from "@/lib/finance/statement-period";
import { clientStatementHref } from "@/lib/finance/statement-screen";

import { DEPOSIT_STATUS, DEPOSITS_NOT_INCOME, DepositsUnavailable, depositDateLine } from "../deposits-screen";

const ENTRIES_PER_PAGE = 25;

const money = (cents: number, currency: PaymentCurrency) => splitCurrency(formatStatementMoney(cents, currency)).amount;
const LINK = cx("underline underline-offset-2", CONTROL_MIN_TOUCH, FOCUS_RING);

const LINE: ReadonlyArray<{ group: DepositGroup; label: string; tone: DataTone }> = [
  { group: "payments", label: "Client payments", tone: "positive" },
  { group: "refunds", label: "Refunds", tone: "attention" },
  { group: "fees", label: "Processing fees", tone: "comparison" },
  { group: "adjustments", label: "Adjustments", tone: "neutral" },
];

function gapText(g: DepositGap, currency: PaymentCurrency): string {
  if (g.kind === "unknown_entry") return `Stripe added an entry Hone does not recognize (${g.type.replace(/_/g, " ")}).`;
  if (g.kind === "entry_does_not_add_up") return "The amount, fee and net of one entry do not agree.";
  if (g.kind === "other_currency") return `One entry is in ${g.currency.toUpperCase()}, so it is not added in.`;
  return `Stripe's entries add up to ${money(g.entriesCents, currency)}, not to the deposit.`;
}

function Calculation({ head, explanation }: { head: DepositHead; explanation: DepositExplanation }) {
  const { currency } = head;
  const { gaps, unresolvedCents } = explanation;
  const open = gaps.length > 0 || unresolvedCents !== 0;
  return (
    <Panel title="How this deposit was worked out" aside={`All amounts in ${currencyLabel(currency)}`}>
      <table className="w-full text-sm">
        <tbody>
          {LINE.map(({ group, label, tone }) => {
            const line = explanation.lines[group];
            const parts = line.parts.length > 1 || (group === "adjustments" && line.parts.length > 0) ? line.parts : [];
            return (
              <tr key={group} className="border-t border-line first:border-t-0">
                <th scope="row" className="py-2.5 pr-3 text-left align-top font-normal text-fg">
                  <span className="inline-flex items-center gap-2"><DataDot tone={tone} />{label}</span>
                  {group !== "fees" && line.count > 0 ? <span className="ml-1.5 text-fg-muted">({line.count})</span> : null}
                  {parts.length > 0 ? (
                    <ul className="mt-1 space-y-0.5 pl-4 text-xs text-fg-muted">
                      {parts.map((p) => <li key={p.label}>{p.label}: <span className="tabular-nums">{money(p.cents, currency)}</span></li>)}
                    </ul>
                  ) : null}
                </th>
                <td className="py-2.5 text-right align-top tabular-nums text-fg">{money(line.cents, currency)}</td>
              </tr>
            );
          })}
          <tr className={cx("border-t border-line", open && "bg-warning-surface text-warning-fg")}>
            <th scope="row" className={cx("py-2.5 pr-3 text-left align-top", open ? "pl-2 font-medium" : "font-normal text-fg")}>
              <span className="inline-flex items-center gap-2"><DataDot tone={open ? "attention" : "neutral"} />Unresolved</span>
            </th>
            <td className={cx("py-2.5 text-right align-top tabular-nums", open ? "pr-2 font-medium" : "text-fg")}>{money(unresolvedCents, currency)}</td>
          </tr>
        </tbody>
        <tfoot>
          <tr className="border-t border-line-strong">
            <th scope="row" className="pt-3 text-left font-semibold text-fg">{head.amountCents < 0 ? "Taken from your bank" : "Deposit"}</th>
            <td className="pt-3 text-right text-base font-semibold tabular-nums text-fg">{money(head.amountCents, currency)}</td>
          </tr>
        </tfoot>
      </table>
      {open ? (
        <div className="rounded-lg bg-warning-surface px-4 py-3 text-sm text-warning-fg">
          <p className="font-medium">{unresolvedCents === 0 ? "These cancel out, but each one still needs a look." : "Why some of this is unresolved"}</p>
          <ul className="mt-1 list-disc space-y-1 pl-5">
            {gaps.map((g, i) => (
              <li key={i}>
                {gapText(g, currency)}{" "}
                <span className="tabular-nums">{g.kind === "other_currency" ? null : money(g.cents, currency)}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <p className="text-xs text-fg-muted">{DEPOSITS_NOT_INCOME}</p>
      <Explain>
        Client payments, less refunds and fees, plus or less any adjustment, make the deposit. Every entry comes from Stripe. Anything that does not fit is shown as unresolved.
      </Explain>
    </Panel>
  );
}

const ISSUE_TITLE: Record<HoneIssue["what"], string> = { payment: "Payment", refund: "Refund", failed_refund: "Failed refund" };

function issueText(i: HoneIssue, currency: PaymentCurrency): string {
  if (i.kind === "not_in_hone") return i.what === "payment" ? "Hone has no record of this payment, so it is not in your Hone income. It may have been taken outside Hone." : "Hone has no record of this refund. It may have been made in Stripe.";
  if (i.kind === "amount_differs") return `Hone recorded ${money(i.honeCents ?? 0, currency)}.`;
  if (i.kind === "cannot_compare") return "Hone's amount is missing or in another currency, so it could not be compared.";
  if (i.kind === "to_confirm") return "Hone knows about this refund. It does not count as done until you confirm it on the visit.";
  if (i.what === "payment") return "Hone does not show this as paid.";
  if (i.what === "refund") return i.honeState === "failed" ? "Hone shows this refund as failed, but Stripe does not." : "Hone does not show this refund as done.";
  if (i.honeState === "payment_refunded") return "This refund failed. Hone shows the payment as fully refunded, so check that the client got the money another way.";
  return i.honeState === "done" ? "This refund failed, but Hone still shows it as done." : "This refund failed, but Hone has not recorded that yet.";
}

const NOTE_TEXT: Record<HoneNote["kind"], string> = {
  failed_later: "This refund later failed. The money comes back in a later deposit.",
  payment_refunded: "Hone shows this payment as fully refunded, but has no separate record of this refund.",
};

type Client = { id: string; displayName: string | null };

function ClientLink({ client, month }: { client: Client; month: YearMonth }) {
  return <PendingLink href={clientStatementHref(client.id, month, "history")} className={LINK}>{client.displayName ?? "Open client"}</PendingLink>;
}

function HoneCheckPanel({ check, currency, day, clientOfEntry, month, retryHref }: { check: HoneCheck | null; currency: PaymentCurrency; day: (iso: string) => string; clientOfEntry: (entryId: string) => Client | null; month: YearMonth; retryHref: string }) {
  const row = (i: HoneIssue | HoneNote, text: string) => {
    const client = clientOfEntry(i.entryId);
    return (
      <li key={i.entryId} className="flex items-start justify-between gap-3 py-2.5 text-sm">
        <div className="min-w-0">
          <p className="font-medium text-fg">{ISSUE_TITLE[i.what]}, {day(i.createdAt)}</p>
          <p className="text-fg-muted">{text}</p>
          {client ? <ClientLink client={client} month={month} /> : null}
        </div>
        <span className="shrink-0 tabular-nums text-fg">{money(i.stripeCents, currency)}</span>
      </li>
    );
  };
  return (
    <Panel title="Checked against Hone">
      {check === null ? (
        <ErrorState title="Hone's own payment records could not be read." description="The amounts above come from Stripe and are not affected." retry={{ href: retryHref }} />
      ) : check.issues.length === 0 ? (
        check.matched === 0 ? <p className="text-sm text-fg-muted">This deposit has no client payment or refund to compare.</p> : (
          <SuccessState mark={<SuccessCheck still />} title={check.matched === 1 ? "The payment or refund in this deposit matches Hone." : `Every payment and refund matches Hone (${check.matched}).`} />
        )
      ) : (
        <>
          <p className="text-sm text-fg">{check.matched} matched. {check.issues.length === 1 ? "1 needs a look." : `${check.issues.length} need a look.`}</p>
          <ul className="divide-y divide-line">
            {check.issues.map((i) => row(i, issueText(i, currency)))}
          </ul>
        </>
      )}
      {check !== null && check.notes.length > 0 ? <ul aria-label="Explained" className="divide-y divide-line border-t border-line">{check.notes.map((n) => row(n, NOTE_TEXT[n.kind]))}</ul> : null}
    </Panel>
  );
}

function Entries({ head, entries, page, month, day, clientOfEntry }: { head: DepositHead; entries: readonly DepositEntry[]; page: number; month: YearMonth; day: (iso: string) => string; clientOfEntry: (entryId: string) => Client | null }) {
  const pg = slicePage([...entries].sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : a.id < b.id ? -1 : 1)), page, ENTRIES_PER_PAGE);
  if (pg.total === 0) return null;
  return (
    <Panel title="Every entry" aside={pg.pages > 1 ? `${pg.from} to ${pg.to} of ${pg.total}` : `${pg.total}`}>
      <ul className="divide-y divide-line">
        {pg.items.map((e) => {
          const client = clientOfEntry(e.id);
          const text = (cents: number) => (e.currency === head.currency ? money(cents, head.currency) : `${(cents / 100).toFixed(2)} ${e.currency.toUpperCase()}`);
          return (
            <li key={e.id} className="flex items-center justify-between gap-3 py-2 text-sm">
              <div className="min-w-0">
                {client ? <ClientLink client={client} month={month} /> : <p className="py-1 font-medium text-fg">{depositEntryLabel(e)}</p>}
                <p className="text-xs text-fg-muted">{client ? `${depositEntryLabel(e)} · ` : ""}{day(e.createdAt)}</p>
              </div>
              <div className="shrink-0 text-right tabular-nums">
                <p className="font-medium text-fg">{text(e.amountCents)}</p>
                {e.feeCents !== 0 ? <p className="text-xs text-fg-muted">Fee {text(e.feeCents)}, net {text(e.netCents)}</p> : null}
              </div>
            </li>
          );
        })}
      </ul>
      {pg.pages > 1 ? (
        <nav aria-label="Entry pages" className="flex justify-between text-sm">
          {pg.page > 1 ? <PendingLink href={depositHref(head.id, month, pg.page - 1)} className={LINK}>Newer entries</PendingLink> : <span />}
          {pg.page < pg.pages ? <PendingLink href={depositHref(head.id, month, pg.page + 1)} className={LINK}>Older entries</PendingLink> : null}
        </nav>
      ) : null}
    </Panel>
  );
}

function Head({ head, pill, testMode }: { head: DepositHead; pill: ReactNode; testMode: boolean }) {
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h2 className="text-2xl font-semibold tabular-nums tracking-tight text-fg">{formatStatementMoney(head.amountCents, head.currency)}</h2>
        {pill}
        {testMode ? <StatusPill>Test mode</StatusPill> : null}
      </div>
      <p className="flex flex-wrap items-center gap-2 text-sm text-fg-muted">
        {depositDateLine(head)}
        <StatusPill tone={DEPOSIT_STATUS[head.status].tone}>{DEPOSIT_STATUS[head.status].label}</StatusPill>
      </p>
      {head.status === "failed" ? <p className="text-sm text-danger-fg">Your bank refused this deposit. The money went back to your Stripe balance and is not in your bank.</p> : null}
      {head.status === "cancelled" ? <p className="text-sm text-fg">This deposit was cancelled. The money stayed in your Stripe balance.</p> : null}
      {head.reversed ? <p className="text-sm text-warning-fg">This deposit was later reversed, so the money left your bank again.</p> : null}
    </div>
  );
}

export function DepositView({ read, timezone, page, month, depositId }: { read: DepositRead; timezone: string; page: number; month: YearMonth; depositId: string }) {
  if (read.access === "refused") return null;
  const retryHref = depositHref(depositId, month);
  if (!read.ok) {
    if (read.reason === "not_found") return <EmptyState title="Deposit not found." description="It is not one of this studio's Stripe deposits." />;
    if (read.reason === "too_many_entries") {
      return (
        <div className="space-y-4">
          <Head head={read.head} testMode={false} pill={<StatusPill tone="warning">Unresolved</StatusPill>} />
          <p className="text-sm text-fg">This deposit has more entries than Hone can add up exactly, so no partial figure is shown. The full {formatStatementMoney(read.head.amountCents, read.head.currency)} is unresolved here. Stripe has the full list.</p>
        </div>
      );
    }
    return <DepositsUnavailable reason={read.reason} retryHref={retryHref} />;
  }

  const { head, detail, testMode } = read;
  if (detail === null) {
    const waiting = head.breakdown === "in_progress";
    return (
      <div className="space-y-4">
        <Head head={head} testMode={testMode} pill={<StatusPill tone={waiting ? "info" : "warning"}>{waiting ? "Not ready yet" : "Unresolved"}</StatusPill>} />
        <Panel title="How this deposit was worked out">
          <p className="text-sm text-fg">
            {waiting
              ? "Stripe is still working out what is in this deposit. Check again once it has arrived."
              : `Stripe does not list what is in this deposit, so the full ${formatStatementMoney(head.amountCents, head.currency)} is unresolved. This happens when a deposit is started by hand or sent instantly.`}
          </p>
          <p className="text-xs text-fg-muted">{DEPOSITS_NOT_INCOME}</p>
        </Panel>
      </div>
    );
  }

  const { explanation, entries, check, clientOf } = detail;
  const sourceOf = new Map(entries.map((e) => [e.id, e.sourceId]));
  const clientOfEntry = (entryId: string): Client | null => {
    const source = sourceOf.get(entryId);
    return source && Object.hasOwn(clientOf, source) ? clientOf[source]! : null;
  };
  const day = (iso: string) => formatLocalDate(localDateString(new Date(iso), timezone));
  const verdict = depositVerdict(explanation, check);
  const pill =
    verdict === "adds_up" ? <StatusPill tone="success">Adds up to the cent</StatusPill>
    : verdict === "unresolved" ? <StatusPill tone="warning">Unresolved</StatusPill>
    : <StatusPill tone="warning">{check === null ? "Not checked against Hone" : `Adds up, ${check.issues.length} to check`}</StatusPill>;
  return (
    <div className="space-y-4">
      <Head head={head} testMode={testMode} pill={pill} />
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <Calculation head={head} explanation={explanation} />
        <HoneCheckPanel check={check} currency={head.currency} day={day} clientOfEntry={clientOfEntry} month={month} retryHref={retryHref} />
      </div>
      <Entries head={head} entries={entries} page={page} month={month} day={day} clientOfEntry={clientOfEntry} />
    </div>
  );
}

export function DepositSkeleton() {
  return (
    <div role="status" className="space-y-4">
      <span className="sr-only">Loading this deposit</span>
      <Skeleton className="h-8 w-48" />
      <Skeleton className="h-5 w-56" />
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <Skeleton className="h-80 w-full rounded-xl" />
        <Skeleton className="h-32 w-full rounded-xl" />
      </div>
    </div>
  );
}

export function BackToDeposits({ month }: { month: YearMonth }) {
  return <p className="text-sm"><PendingLink href={depositsHref(month)} className={LINK}>All deposits</PendingLink></p>;
}
