"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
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
          <h2>This visit</h2>
          {blocks.map(({ id, label }, i) => (
            <button key={id} type="button" onClick={() => jumpTo(`area-${id}`)}>
              <span>{i + 1}</span>{label}
            </button>
          ))}
        </>
      )}
      <h2>Jump to</h2>
      {links.map(([id, label], i) => (
        <button key={id} type="button" onClick={() => jumpTo(id)}>
          <span>{String(i + 1).padStart(2, "0")}</span>{label}
        </button>
      ))}
    </nav>
  );
}

export function ChartActionBar() {
  if (useChartingView() !== "new") return null;
  return (
    <div className={styles.actions}>
      <button type="button" className="min-h-11 px-2 text-sm font-medium" onClick={() => jumpTo("finish-appointment")}>
        Review &amp; finish ↓
      </button>
      <ChartCheckoutButton />
    </div>
  );
}
