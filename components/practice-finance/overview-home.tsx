"use client";

import { Suspense, use, useCallback, useState, type ReactNode } from "react";

import { PendingLink } from "@/components/pending-link";
import { FOCUS_RING, cx } from "@/components/ui/control-base";
import { ErrorState } from "@/components/ui/feedback-state";
import { Panel } from "@/components/ui/panel";
import { Skeleton } from "@/components/ui/skeleton";
import type { PracticeFinanceData } from "@/lib/practice-finance/data";
import type { OutstandingRead } from "@/lib/practice-finance/outstanding";
import type { Overview } from "@/lib/practice-finance/overview";
import type { Period } from "@/lib/practice-finance/period";
import { overviewRange, type ServiceBook, type ServiceBookRead } from "@/lib/practice-finance/service-book";

import type { OverviewReads, PracticeFinanceApi } from "./api";
import { Collected } from "./collected";
import { LookingAhead } from "./looking-ahead";
import { OutstandingBalances, OutstandingNote } from "./outstanding";
import { ServiceValue, ServiceValueSkeleton } from "./service-value";
import { Sheet } from "./sheet";
import { VisitLines, type VisitDrill } from "./visit-lines";

const HEADING = "text-base font-semibold";

function Loaded<T>({ read, children }: { read: Promise<T>; children: (value: T) => ReactNode }) {
  return children(use(read));
}

function BookFailed({ what, reason, onRetry }: { what: string; reason: Extract<ServiceBookRead, { ok: false }>["reason"]; onRetry: () => void }) {
  if (reason === "refused") return <ErrorState title="Only the studio owner can see this" description="Reload the page if you switched studios in another tab." />;
  if (reason === "too_many") return <ErrorState title="There are too many visits to add up here" description="No total is shown, because it would leave some visits out." />;
  return <ErrorState title={`${what} couldn't be read`} description="This does not mean it is zero." retry={{ onRetry }} />;
}

function PanelSkeleton({ label, className }: { label: string; className: string }) {
  return <div role="status" aria-label={label} className={cx("flex flex-col gap-3", className)}><Skeleton className="h-8 w-40" /><Skeleton className="w-full flex-1" /></div>;
}

export function OverviewHome({ data, api, reads, period, overview, children }: { data: PracticeFinanceData; api: PracticeFinanceApi; reads: OverviewReads; period: Period; overview: Overview; children: ReactNode }) {
  const [service, setService] = useState(reads.service);
  const [owed, setOwed] = useState(reads.owed);
  const [drill, setDrill] = useState<VisitDrill | null>(null);
  const [open, setOpen] = useState(false);
  const { currency, taxLabel } = data.studio;
  const today = data.todayLocal;
  const openDrill = useCallback((d: VisitDrill) => { setDrill(d); setOpen(true); }, []);
  const close = useCallback(() => setOpen(false), []);
  const retryService = () => { const p = overviewRange(today); setService(api.loadServiceBook(p.start, p.end).catch((): ServiceBookRead => ({ ok: false, reason: "read_failed" }))); };
  const retryOwed = () => setOwed(api.loadOutstanding().catch((): OutstandingRead => ({ status: "failed" })));
  const withBook = (what: string, show: (book: ServiceBook) => ReactNode) => (
    <Loaded read={service}>{(r) => (r.ok ? show(r.book) : <BookFailed what={what} reason={r.reason} onRetry={retryService} />)}</Loaded>
  );

  return (
    <div className="flex flex-col gap-4">
      <section id="service-value" aria-labelledby="service-value-title" className="flex scroll-mt-24 flex-col gap-3">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4">
          <h2 id="service-value-title" className={HEADING}>Service value</h2>
          <PendingLink href="/financials?period=month" className={cx("inline-flex min-h-[44px] items-center rounded-sm text-sm underline underline-offset-4 pointer-fine:min-h-8", FOCUS_RING)}>Payment counts in Financials</PendingLink>
        </div>
        <Suspense fallback={<ServiceValueSkeleton />}>{withBook("Service value", (book) => <ServiceValue book={book} currency={currency} onOpen={openDrill} />)}</Suspense>
      </section>

      <Collected revenue={data.revenue} period={period} today={today} currency={currency} taxLabel={taxLabel} moneyIn={overview.ok ? overview.current : null} onOpen={openDrill} />

      <Panel title="Outstanding payments" aside="All dates">
        <Suspense fallback={<PanelSkeleton label="Loading balances" className="h-64" />}>
          <Loaded read={owed}>{(r) => (r.status === "ok" ? <OutstandingBalances owed={r} revenue={data.revenue} currency={currency} />
            : r.status === "off" ? <p className="text-sm text-fg-muted">The list of balances still owed is not turned on for your studio yet. Unpaid visits are not counted as money collected.</p>
              : <ErrorState title="Balances couldn't be read" description="This does not mean nothing is owed." retry={{ onRetry: retryOwed }} />)}</Loaded>
        </Suspense>
        <OutstandingNote href={data.outstandingHref} />
      </Panel>

      <h2 className={cx(HEADING, "pt-2")}>Performance</h2>
      {children}

      <Panel title="Looking ahead">
        <Suspense fallback={<PanelSkeleton label="Loading scheduled visits" className="h-80" />}>{withBook("Scheduled value", (book) => <LookingAhead book={book} currency={currency} onOpen={openDrill} />)}</Suspense>
      </Panel>

      <Sheet open={open} title={drill?.title ?? ""} onClose={close} wide>{drill ? <VisitLines key={drill.title} drill={drill} currency={currency} /> : null}</Sheet>
    </div>
  );
}
