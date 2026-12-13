"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { MarkAppointmentCompleteControl } from "@/components/appointment/mark-complete-control";
import { useChartingView } from "@/components/charting-view-context";
import styles from "./workspace.module.css";

const QuickCheckoutModal = dynamic(
  () => import("@/components/quick-checkout-modal").then((mod) => mod.QuickCheckoutModal),
  { loading: () => <p role="status" className="fixed bottom-4 right-4 z-50 rounded-lg bg-neutral-900 p-3 text-white">Opening checkout…</p> },
);

const OpenCheckout = createContext<(() => void) | null>(null);

export function ChartCheckout({ children, appointmentId }: {
  children: ReactNode;
  appointmentId: string | null;
}) {
  const [open, setOpen] = useState(false);
  const router = useRouter();
  return (
    <OpenCheckout.Provider value={appointmentId ? () => setOpen(true) : null}>
      {children}
      {open && appointmentId && (
        <QuickCheckoutModal open appointmentId={appointmentId} onClose={() => {
          setOpen(false);
          router.refresh();
        }} />
      )}
    </OpenCheckout.Provider>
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

export function ChartNavigation({ blocks, laser }: {
  blocks: { id: string; label: string }[];
  laser: boolean;
}) {
  if (useChartingView() !== "new") return null;
  const links = [
    ["chart-treatment", laser ? "Treatment zones" : "Treatment area"],
    ...laser ? [] : [["new-view-step-2", "Machine settings"], ["new-view-step-3", "Observations"]],
    ["chart-next", "Next visit note"],
    ["chart-photos", "Session photos"],
    ["finish-appointment", "Finish visit"],
  ];
  return (
    <nav aria-label="Chart sections" className={styles.navigation}>
      {blocks.length > 0 && (
        <>
          <h2 data-visit>This visit</h2>
          {blocks.map(({ id, label }, i) => (
            <button key={id} type="button" onClick={() => jumpTo(`area-${id}`)}>
              <span>{i + 1}</span>{label}
            </button>
          ))}
        </>
      )}
      <h2 data-jump>Jump to</h2>
      {links.map(([id, label], i) => (
        <button key={id} type="button" data-jump onClick={() => jumpTo(id)}>
          <span>{String(i + 1).padStart(2, "0")}</span>{label}
        </button>
      ))}
    </nav>
  );
}

export function ChartSectionBar({ laser, memory }: { laser: boolean; memory: boolean }) {
  if (useChartingView() !== "new") return null;
  const links: [string, string][] = [
    ["chart-treatment", "Area"],
    ...(laser ? [] : ([["new-view-step-2", "Settings"], ["new-view-step-3", "Response"]] as [string, string][])),
    ["chart-next", "Notes"],
    ["finish-appointment", "Finish"],
    ...(memory ? ([["treatment-memory", "Memory"]] as [string, string][]) : []),
  ];
  return (
    <nav aria-label="Chart sections bar" className={styles.sectionBar}>
      {links.map(([id, label]) => (
        <a key={id} href={`#${id}`}>{label}</a>
      ))}
    </nav>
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
        <strong>{done ? "Chart complete" : blocks > 0 ? `${blocks} treatment block${blocks === 1 ? "" : "s"}` : "Treatment chart"}</strong>
        <small role="status">{notice ?? (done ? paymentLabel ?? "" : "Save each settings block before leaving this page")}</small>
      </div>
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
