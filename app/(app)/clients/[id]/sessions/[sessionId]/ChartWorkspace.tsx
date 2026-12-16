"use client";

import { createContext, useContext, useRef, useState, type ReactNode, type RefObject } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { MarkAppointmentCompleteControl } from "@/components/appointment/mark-complete-control";
import { DashboardCheckoutEntry } from "@/components/dashboard-checkout-entry";
import { useChartingView } from "@/components/charting-view-context";
import { VisitSaveControl } from "@/components/charting-visit-save";
import { FOCUS_RING } from "@/components/ui/control-base";
import type { ChartCheckoutEntry } from "./chart-checkout-entry";
import styles from "./workspace.module.css";

const QuickCheckoutModal = dynamic(
  () => import("@/components/quick-checkout-modal").then((mod) => mod.QuickCheckoutModal),
  { loading: () => <p role="status" className="fixed bottom-4 right-4 z-50 rounded-lg bg-neutral-900 p-3 text-white">Opening checkout…</p> },
);

const OpenCheckout = createContext<(() => void) | null>(null);
const FinishFlow = createContext<{ entry: ChartCheckoutEntry | null; trigger: RefObject<(() => void) | null> } | null>(null);

export function ChartCheckout({ children, entry }: {
  children: ReactNode;
  entry: ChartCheckoutEntry | null;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<(() => void) | null>(null);
  const router = useRouter();
  const opener = entry?.kind === "checkout" ? () => setOpen(true)
    : entry?.kind === "finish_and_checkout" ? () => trigger.current?.()
    : null;
  return (
    <OpenCheckout.Provider value={opener}>
      <FinishFlow.Provider value={{ entry, trigger }}>
        {children}
      </FinishFlow.Provider>
      {open && entry?.kind === "checkout" && (
        <QuickCheckoutModal open stayOnPage appointmentId={entry.appointmentId} onClose={() => {
          setOpen(false);
          router.refresh();
        }} />
      )}
    </OpenCheckout.Provider>
  );
}

// Constraint: stays mounted after the visit completes, so its open checkout survives the refresh.
export function ChartFinishCheckout() {
  const flow = useContext(FinishFlow);
  const entry = flow?.entry ?? null;
  const [started, setStarted] = useState(entry?.kind === "finish_and_checkout" ? entry : null);
  if (entry?.kind === "finish_and_checkout" && entry.appointmentId !== started?.appointmentId) setStarted(entry);
  if (!flow || !started) return null;
  const finished = entry?.kind === "checkout" && entry.appointmentId === started.appointmentId;
  if (!finished && entry?.kind !== "finish_and_checkout") return null;
  return (
    <DashboardCheckoutEntry
      appointmentId={started.appointmentId}
      startsAt={started.startsAt}
      status={finished ? "completed" : "confirmed"}
      paymentState={started.paymentState}
      externalTrigger={flow.trigger}
      stayOnPage
    >
      {null}
    </DashboardCheckoutEntry>
  );
}

export function ChartCheckoutButton() {
  const open = useContext(OpenCheckout);
  const view = useChartingView();
  if (view !== "new" || !open) return null;
  return (
    <button type="button" onClick={open} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-neutral-900 px-5 py-2 text-sm font-medium text-white hover:bg-neutral-800 dark:bg-white dark:text-neutral-900">
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
        <rect x="2" y="5" width="20" height="14" rx="3" /><path d="M2 10h20M6 15h4"/>
      </svg>
      Checkout
    </button>
  );
}

function jumpTo(id: string) {
  const target = document.getElementById(id) ??
    document.querySelector<HTMLElement>(`[data-testid="${id}"]`) ??
    document.getElementById("chart-treatment");
  if (!target) return;
  target.tabIndex = -1;
  target.focus({ preventScroll: true });
  target.scrollIntoView({ block: "start" });
}

export function ChartPaymentDue({ amount }: { amount: string | null }) {
  const open = useContext(OpenCheckout);
  if (useChartingView() !== "new" || !open) return null;
  return (
    <section className={styles.paymentDue} data-testid="chart-payment-due">
      <div>
        <h2>{amount ? `Payment due · ${amount}` : "Payment due"}</h2>
        <p>Checkout is available before or after charting.</p>
      </div>
      <ChartCheckoutButton />
    </section>
  );
}

export function ChartUnlinkedCheckout() {
  if (useChartingView() !== "new") return null;
  return (
    <section className={styles.paymentDue} data-testid="chart-checkout-unlinked">
      <div>
        <h2>Not linked to an appointment</h2>
        <p>Checkout needs an appointment. Check out from the client&rsquo;s appointment on the Calendar.</p>
      </div>
      <Link href="/calendar" className="inline-flex min-h-11 items-center justify-center rounded-lg border border-neutral-300 px-5 py-2 text-sm font-medium dark:border-neutral-700">
        Open Calendar
      </Link>
    </section>
  );
}

export function ChartPaymentDetails({ needsAttention, children }: {
  needsAttention: boolean;
  children: ReactNode;
}) {
  const view = useChartingView();
  return (
    <details className={styles.paymentDetails} open={view !== "new" || needsAttention}>
      <summary className={FOCUS_RING}>Payment details</summary>
      {children}
    </details>
  );
}

export type ChartComplete =
  | { kind: "needs_block" }
  | { kind: "ready"; appointmentId: string; startsAt: string }
  | { kind: "done"; href: string };

export function ChartActionBar({ blocks, complete, paymentLabel }: {
  blocks: number;
  complete: ChartComplete | null;
  paymentLabel: string | null;
}) {
  const [notice, setNotice] = useState<string | null>(null);
  if (useChartingView() !== "new") return null;
  const done = complete?.kind === "done";
  return (
    <div className={styles.actions}>
      <div className={styles.actionMeta}>
        <strong>{done && blocks > 0 ? "Chart complete" : blocks > 0 ? `${blocks} treatment block${blocks === 1 ? "" : "s"}` : "Treatment chart"}</strong>
        <small role="status">{notice ?? (done && blocks > 0 ? paymentLabel ?? "" : done ? "Visit finished. Save a settings block to chart it." : "Save each settings block before leaving this page")}</small>
      </div>
      <VisitSaveControl compact />
      <ChartCheckoutButton />
      {complete?.kind === "done" ? (
        <Link href={complete.href} className={styles.primaryAction}>Back to Sessions</Link>
      ) : complete?.kind === "ready" ? (
        <MarkAppointmentCompleteControl
          appointmentId={complete.appointmentId}
          startsAt={complete.startsAt}
          label="Complete chart"
          testId="chart-complete"
          buttonClassName={styles.primaryAction}
        />
      ) : complete?.kind === "needs_block" ? (
        <button type="button" className={styles.primaryAction} onClick={() => setNotice("Save at least one settings block before finishing.")}>
          Complete chart
        </button>
      ) : (
        <button type="button" className="min-h-11 px-2 text-sm font-medium" onClick={() => jumpTo("finish-appointment")}>
          Review &amp; finish ↓
        </button>
      )}
    </div>
  );
}
