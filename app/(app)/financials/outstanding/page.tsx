import Link from "next/link";
import { CheckoutButton } from "@/components/checkout-button";
import { formatMoney, type PaymentCurrency } from "@/lib/billing/payment-jurisdiction";
import { loadOutstandingBalances, pageOf, type OutstandingClient, type OutstandingVisit } from "@/lib/billing/outstanding-list";
import type { AmountUnavailableReason } from "@/lib/billing/outstanding-balance";
import { NO_SECOND_PAYMENT_NOTE, PART_PAID_LABEL, partPaidText, unconfirmedText } from "@/lib/billing/part-paid";
import { formatRecordedTax } from "@/lib/billing/tax/recorded-sale-tax";
import { dashboardUnpaidEnabled } from "@/lib/dashboard/unpaid-gate";
import { FEE_NOT_RECORDED_COPY, UNKNOWN_REASON_COPY } from "@/lib/finance/statement-document";
import { splitCurrency } from "@/lib/finance/statement-money";
import { REFUNDED_LABEL, unknownReasonLabel } from "@/lib/finance/statement-screen";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";

export const dynamic = "force-dynamic";

export const metadata = { title: "Outstanding balances" };

const BASE = "/financials/outstanding";

function fmtDate(iso: string, tz: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, dateStyle: "medium" }).format(new Date(iso));
}

function money(cents: number, currency: string): string {
  return formatMoney(cents, currency === "cad" || currency === "usd" ? (currency as PaymentCurrency) : null);
}

function taxLine(v: OutstandingVisit): string | null {
  return formatRecordedTax(v.tax, (c) => splitCurrency(money(c, v.currency)).amount, v.settledCents);
}

function whyNotCounted(reason: AmountUnavailableReason): string {
  if (reason === "refunded") return REFUNDED_LABEL;
  if (reason === "fee_not_recorded") return FEE_NOT_RECORDED_COPY;
  if (reason === "no_payment_record") return `${UNKNOWN_REASON_COPY.no_payment_record} · ${FEE_NOT_RECORDED_COPY}`;
  return unknownReasonLabel(reason);
}

function totalLine(c: OutstandingClient): string {
  return c.totals.map((t) => money(t.cents, t.currency)).join(" + ");
}

export default async function OutstandingBalancesPage({ searchParams }: { searchParams: Promise<{ page?: string | string[] }> }) {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner") {
    return <section className="rounded-lg border border-line bg-surface-sunken p-6 text-sm text-fg">Only the studio owner can see outstanding balances.</section>;
  }
  if (!dashboardUnpaidEnabled()) {
    return <section className="rounded-lg border border-line bg-surface-sunken p-6 text-sm text-fg">Outstanding balances are not turned on for this studio yet.</section>;
  }

  const sp = await searchParams;
  const requested = Number(Array.isArray(sp.page) ? sp.page[0] : sp.page ?? "1");
  const load = await loadOutstandingBalances({
    studioId: studio.id,
    studioTimezone: studio.timezone,
    viewerIsOwner: practitioner.role === "owner",
    now: new Date(),
  }).catch(() => ({ ok: false as const }));

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 py-6">
      <p className="text-sm">
        <Link href="/financials" className="underline underline-offset-2">Back to Financials</Link>
      </p>
      <h1 className="text-xl font-semibold">Outstanding balances</h1>
      {!load.ok ? (
        <p data-testid="outstanding-unavailable" className="text-sm">Could not load the list. Nothing was changed. Reload to try again.</p>
      ) : (
        <OutstandingBody load={load} requested={requested} timezone={studio.timezone} />
      )}
    </main>
  );
}

function OutstandingBody({
  load,
  requested,
  timezone,
}: {
  load: Extract<Awaited<ReturnType<typeof loadOutstandingBalances>>, { ok: true }>;
  requested: number;
  timezone: string;
}) {
  const { rows, page, pages } = pageOf(load.clients, requested);
  const visits = load.clients.reduce((n, c) => n + c.visits.length, 0);
  return (
    <>
      <p data-testid="outstanding-summary" className="text-sm text-fg">
        {load.clients.length === 0
          ? load.scanComplete && load.unverifiable.length === 0
            ? "No client owes anything for a finished visit."
            : "No outstanding balances were confirmed. Some visits still need checking."
          : `${load.clients.length} ${load.clients.length === 1 ? "client owes" : "clients owe"} for ${visits} finished ${visits === 1 ? "visit" : "visits"}.`}{" "}
        Opening a visit does not charge anything.
      </p>
      {load.clients.some((c) => c.visits.some((v) => v.atCurrentPrice)) && (
        <p data-testid="outstanding-current-price" className="text-xs text-fg-muted">
          Some visits have no recorded fee, so they use today’s price before any tax. A client statement does not show a
          balance for those visits until a payment or an amount owed is recorded.
        </p>
      )}
      {!load.scanComplete && (
        <p data-testid="outstanding-scan-limit" className="text-xs text-warning-fg">
          Only the {load.scanned.toLocaleString()} most recent finished visits were checked, so older balances may be missing.
        </p>
      )}
      {rows.length > 0 && (
        <ul data-testid="outstanding-list" className="divide-y divide-line">
          {rows.map((c) => (
            <li key={c.clientId} className="py-3">
              <details>
                <summary className="flex min-h-[44px] cursor-pointer flex-wrap items-center justify-between gap-2">
                  <span className="font-medium">{c.clientName}</span>
                  <span className="text-sm">
                    <span data-testid="outstanding-client-total" className="font-medium">{totalLine(c)}</span>
                    <span className="text-fg-muted"> · {c.visits.length} {c.visits.length === 1 ? "visit" : "visits"} · oldest {fmtDate(c.oldestEndsAt, timezone)}</span>
                  </span>
                </summary>
                <ul className="mt-2 flex flex-col gap-2 pl-2">
                  {c.visits.map((v) => (
                    <li key={v.appointmentId} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                      <span>
                        Ended {fmtDate(v.endsAt, timezone)} · {money(v.outstandingCents, v.currency)} owed{v.atCurrentPrice ? " at today’s price" : ""}
                        {v.partPaid && (
                          <span data-testid="outstanding-visit-part-paid" className="block tabular-nums">
                            {PART_PAID_LABEL} · {partPaidText(v.partPaid)}
                          </span>
                        )}
                        {!v.partPaid && v.unconfirmedCents > 0 && (
                          <span data-testid="outstanding-visit-unconfirmed" className="block tabular-nums">{unconfirmedText(v.unconfirmedCents)}</span>
                        )}
                        {v.secondPaymentBlocked && <span data-testid="outstanding-visit-no-second-payment" className="block">{NO_SECOND_PAYMENT_NOTE}</span>}
                        {v.tax && <span data-testid="outstanding-visit-tax" className="block text-xs text-fg-muted">{taxLine(v)}</span>}
                      </span>
                      {v.secondPaymentBlocked ? (
                        <Link href={`/calendar/${v.appointmentId}`} className="inline-flex min-h-[44px] items-center underline underline-offset-2">Open visit</Link>
                      ) : (
                        <CheckoutButton appointmentId={v.appointmentId} status="completed" label="Collect" variant="compact" />
                      )}
                    </li>
                  ))}
                </ul>
                {!c.clientId.startsWith("appointment:") && (
                  <p className="mt-2 flex flex-wrap gap-4 text-sm">
                    <Link href={`/clients/${c.clientId}?tab=billing`} className="inline-flex min-h-[44px] items-center underline underline-offset-2">Payment history</Link>
                    <Link href={`/financials/statements/${c.clientId}`} className="inline-flex min-h-[44px] items-center underline underline-offset-2">Statement</Link>
                  </p>
                )}
              </details>
            </li>
          ))}
        </ul>
      )}
      {pages > 1 && (
        <nav aria-label="Pages" className="flex gap-4 text-sm">
          {page > 1 && <Link href={`${BASE}?page=${page - 1}`} className="underline underline-offset-2">Previous</Link>}
          <span>Page {page} of {pages}</span>
          {page < pages && <Link href={`${BASE}?page=${page + 1}`} className="underline underline-offset-2">Next</Link>}
        </nav>
      )}
      {load.unverifiable.length > 0 && (
        <section data-testid="outstanding-unverifiable" className="flex flex-col gap-2 border-t border-line pt-4">
          <h2 className="text-sm font-semibold">Not counted above</h2>
          <p className="text-xs text-fg">
            Hone cannot verify the amount for these finished visits, for example because a card payment or refund is still
            pending, so they are not added to any total. Open each one to check it.
          </p>
          <ul className="flex flex-col gap-1 text-sm">
            {load.unverifiable.map((u) => (
              <li key={u.appointmentId} className="flex flex-wrap items-center justify-between gap-2">
                <span>{u.clientName} · ended {fmtDate(u.endsAt, timezone)} · {whyNotCounted(u.reason)}</span>
                <Link href={`/calendar/${u.appointmentId}`} className="inline-flex min-h-[44px] items-center underline underline-offset-2">Open visit</Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
