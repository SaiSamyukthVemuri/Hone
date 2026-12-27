"use client";

import { createContext, useActionState, useContext, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import Link from "next/link";
import { unstable_rethrow, useRouter } from "next/navigation";
import { DashboardCheckoutEntry } from "@/components/dashboard-checkout-entry";
import { CompletedVisitCheckout } from "@/components/completed-visit-checkout";
import { InsuredVisitNote } from "@/components/insured-visit-note";
import type { VisitInsurance } from "@/lib/insurance/visit-insurance";
import type { PaymentCurrency } from "@/lib/billing/payment-jurisdiction";
import { useChartingView } from "@/components/charting-view-context";
import { useKeptPress } from "@/components/kept-press";
import { useKeyboardInset } from "@/components/use-keyboard-inset";
import { useVisitDraftSummary } from "@/components/charting-visit-draft";
import { useVisitSave } from "@/components/charting-visit-save";
import { markAftercareExplainedAction } from "@/app/(app)/records/actions";
import { DoneChartingButton } from "./DoneChartingButton";
import type { PaymentDueSummary, VisitStates } from "./visit-states";
import { cx, FOCUS_RING } from "@/components/ui/control-base";
import { linkChartToVisitAction } from "./link-visit-actions";
import type { LinkableVisit, LinkChartOutcome } from "@/lib/sessions/link-chart-to-visit";
import { actionFailureMessage } from "@/lib/actions/action-result";
import type { ChartCheckoutEntry } from "./chart-checkout-entry";
import styles from "./workspace.module.css";

const OpenCheckout = createContext<{ visit: string; open: () => void } | null>(null);
const FinishFlow = createContext<{ resultAppointmentId: string | null; entry: ChartCheckoutEntry | null; trigger: RefObject<(() => void) | null> } | null>(null);

export function ChartCheckout({ children, entry, resultAppointmentId = null }: {
  resultAppointmentId?: string | null;
  children: ReactNode;
  entry: ChartCheckoutEntry | null;
}) {
  const [openId, setOpenId] = useState<string | null>(null);
  const visibleId = entry?.kind === "checkout" ? entry.appointmentId : resultAppointmentId;
  if (openId && openId !== visibleId) setOpenId(null);
  const trigger = useRef<(() => void) | null>(null);
  const router = useRouter();
  const opener = entry && {
    visit: entry.appointmentId,
    open: entry.kind === "checkout" ? () => setOpenId(entry.appointmentId) : () => trigger.current?.(),
  };
  return (
    <OpenCheckout.Provider value={opener}>
      <FinishFlow.Provider value={{ entry, trigger, resultAppointmentId }}>
        {children}
      </FinishFlow.Provider>
      {openId && openId === visibleId && (
        <CompletedVisitCheckout stayOnPage appointmentId={openId} onClose={() => {
          setOpenId(null);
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
  const finished = entry?.kind === "checkout"
    ? entry.appointmentId === started.appointmentId
    : !entry && flow.resultAppointmentId === started.appointmentId;
  if (!finished && entry?.kind !== "finish_and_checkout") return null;
  return (
    <DashboardCheckoutEntry
      key={started.appointmentId}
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
  const checkout = useContext(OpenCheckout);
  const shown = useChartingView() === "new" ? checkout : null;
  const press = useKeptPress(shown?.visit ?? null, () => shown?.open());
  if (!shown) return null;
  return (
    <button type="button" {...press} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-md bg-neutral-900 px-5 py-2 text-sm font-medium text-white hover:bg-neutral-800 dark:bg-white dark:text-neutral-900">
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
        <rect x="2" y="5" width="20" height="14" rx="3" /><path d="M2 10h20M6 15h4"/>
      </svg>
      Checkout
    </button>
  );
}

export function ChartInsuranceNote({ insurance, currency }: { insurance: VisitInsurance; currency: PaymentCurrency | null }) {
  const checkout = useContext(OpenCheckout);
  return (
    <InsuredVisitNote insurance={insurance} currency={currency}>
      {checkout && insurance !== "unreadable" && (
        <button type="button" onClick={checkout.open} className={cx("mt-2 inline-flex min-h-11 items-center justify-center rounded-md border border-neutral-300 px-4 text-sm font-medium hover:bg-neutral-50 dark:border-neutral-700 dark:hover:bg-neutral-800", FOCUS_RING)}>
          Take the client&apos;s part
        </button>
      )}
    </InsuredVisitNote>
  );
}

export function ChartPaymentDue({ due }: { due: PaymentDueSummary | null }) {
  const canCheckOut = useContext(OpenCheckout) !== null;
  if (useChartingView() !== "new" || !canCheckOut) return null;
  return (
    <section className={styles.paymentDue} data-testid="chart-payment-due">
      <div>
        <h2>{due ? `Payment due · ${due.total}` : "Payment due"}</h2>
        {due?.tax ? (
          <dl className={styles.dueBreakdown} data-testid="chart-payment-breakdown">
            <div><dt>Subtotal</dt><dd>{due.subtotal}</dd></div>
            <div><dt>{due.tax.label}</dt><dd>{due.tax.amount}</dd></div>
            <div><dt>Total</dt><dd>{due.total}</dd></div>
          </dl>
        ) : (
          <p>Checkout is available before or after charting.</p>
        )}
      </div>
      <ChartCheckoutButton />
    </section>
  );
}

const PANEL_BUTTON = "inline-flex min-h-11 items-center justify-center rounded-lg px-5 py-2 text-sm font-medium";

function LinkVisitForm({ sessionId, clientId, visit }: { sessionId: string; clientId: string; visit: LinkableVisit }) {
  const [state, action, pending] = useActionState(async (prev: LinkChartOutcome | null, formData: FormData): Promise<LinkChartOutcome> => {
    try {
      return await linkChartToVisitAction(prev, formData);
    } catch (error) {
      unstable_rethrow(error);
      return { ok: false, error: actionFailureMessage(error, "Could not link this chart. Check your connection and that you are signed in, then try again.") };
    }
  }, null);
  // Constraint: the hidden label keeps the button's width, so "Book a visit" does not move under a second press.
  const label = visit.dateLabel ? `Link to the ${visit.timeLabel} visit on ${visit.dateLabel}` : `Link to today's ${visit.timeLabel} visit`;
  return (
    <form action={action} className="flex flex-col gap-1">
      <input type="hidden" name="session_id" value={sessionId} />
      <input type="hidden" name="client_id" value={clientId} />
      <input type="hidden" name="appointment_id" value={visit.id} />
      <button type="submit" disabled={pending} className={cx(PANEL_BUTTON, "relative bg-neutral-900 text-white hover:bg-neutral-800 disabled:opacity-60 dark:bg-white dark:text-neutral-900", FOCUS_RING)}>
        <span className={pending ? "invisible" : undefined}>{label}</span>
        {pending && <span className="absolute">Linking…</span>}
      </button>
      {state && !state.ok && <p role="alert" className="text-sm text-danger-fg">{state.error}</p>}
    </form>
  );
}

export function ChartUnlinkedCheckout({ sessionId, clientId, visits, pricePaidRecorded = false }: {
  sessionId: string;
  clientId: string;
  visits: readonly LinkableVisit[] | null;
  pricePaidRecorded?: boolean;
}) {
  return (
    <section className={styles.paymentDue} data-testid="chart-checkout-unlinked">
      <div>
        <h2>Not linked to a visit</h2>
        <p>
          {visits === null
            ? "Checkout runs on a visit, but this client's visits could not be loaded. Reload the page to try again."
            : visits.length > 0
              ? "Checkout runs on a visit. Link this chart to the visit it belongs to. A link cannot be changed later."
              : "Checkout runs on a visit, and there is none this chart can use. Book one for today with the practitioner on this chart, then link it here."}
        </p>
        {pricePaidRecorded && (
          <p>This chart already has a price recorded as paid. Check it before you take payment again.</p>
        )}
      </div>
      {visits !== null && (
        <div className="flex flex-wrap items-start gap-2">
          {visits.map((visit) => (
            <LinkVisitForm key={visit.id} sessionId={sessionId} clientId={clientId} visit={visit} />
          ))}
          <Link href={`/clients/${clientId}?book=1`} className={cx(PANEL_BUTTON, "border border-neutral-300 dark:border-neutral-700", FOCUS_RING)}>
            Book a visit
          </Link>
        </div>
      )}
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

export type ChartFinish = {
  completion?: { clientId: string; action: (fd: FormData) => Promise<{ ok: true } | { ok: false; error: string }> };
  sessionId: string;
  doneHref: string;
  aftercareExplained: boolean;
  finished?: boolean;
};

const UNSAVED = new Set(["held", "failed", "unknown"]);

// Constraint: Finish chart saves open sections first; it never completes the appointment or takes payment.
export function FinishChartButton({ finish, view }: { finish: ChartFinish; view: "new" | "classic" }) {
  const save = useVisitSave();
  const { unsavedTreatment } = useVisitDraftSummary();
  if ((useChartingView() === "new") !== (view === "new")) return null;
  async function saveFirst() {
    const results = save?.hasSections ? await save.saveVisit() : [];
    if (results === null) return "Saving is already running. Try again in a moment.";
    if (results.some(r => UNSAVED.has(r.outcome.status))) return "Some sections were not saved. See the message on that section.";
    return null;
  }
  return (
    <DoneChartingButton
      sessionId={finish.sessionId}
      doneHref={finish.doneHref}
      aftercareExplained={finish.aftercareExplained}
      markAction={markAftercareExplainedAction}
      beforeDone={saveFirst}
      openBlock={view === "new" && unsavedTreatment}
      completeAction={finish.completion?.action}
      clientId={finish.completion?.clientId}
      label="Finish chart"
    />
  );
}

export function VisitStateStrip({ states, placement = "bar" }: { states: VisitStates; placement?: "header" | "bar" }) {
  const items = [
    ["appointment", "Appointment", states.appointment],
    ["chart", "Chart", states.chart],
    ["payment", "Payment", states.payment],
  ] as const;
  const header = placement === "header";
  return (
    <ul className={header ? styles.headerStates : styles.visitStates} data-testid={header ? "header-states" : "visit-states"}>
      {items.map(([key, name, state]) => state && (
        <li key={key} className={header ? styles.badgeGroup : undefined} data-testid={`${header ? "header-state" : "visit-state"}-${key}`} data-done={state.done}>
          <small>{name}</small>
          <span className={header ? styles.badge : undefined}>{state.done ? "✓ " : ""}{state.label}</span>
        </li>
      ))}
    </ul>
  );
}

export function ChartActionBar({ states, finish }: { states: VisitStates; finish: ChartFinish }) {
  useKeyboardInset();
  const canCheckOut = useContext(OpenCheckout) !== null;
  const isNew = useChartingView() === "new" && (canCheckOut || !finish.finished);
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!isNew || !bar.current || typeof ResizeObserver === "undefined") return;
    const root = document.documentElement;
    const watch = new ResizeObserver(([entry]) => root.style.setProperty("--chart-bar", `${(entry.target as HTMLElement).offsetHeight}px`));
    watch.observe(bar.current, { box: "border-box" });
    return () => {
      watch.disconnect();
      root.style.removeProperty("--chart-bar");
    };
  }, [isNew]);
  if (!isNew) return null;
  return (
    <div ref={bar} className={styles.actions} data-testid="chart-action-bar">
      <VisitStateStrip states={states} />
      <ChartCheckoutButton />
      {!finish.finished && <span data-finish-chart="" className="contents"><FinishChartButton finish={finish} view="new" /></span>}
    </div>
  );
}
