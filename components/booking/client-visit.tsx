import type { ReactNode } from "react";

import { FOCUS_RING, PRESS_TRANSITION, cx } from "@/components/ui/control-base";
import { SuccessCheck } from "@/components/ui/success-check";

const CLIENT_BUTTON = cx("inline-flex min-h-12 items-center justify-center rounded-full px-6 py-3 text-center text-[15px] font-medium disabled:cursor-not-allowed disabled:opacity-50", FOCUS_RING, PRESS_TRANSITION);

export const CLIENT_PRIMARY = cx(CLIENT_BUTTON, "bg-[#0A0A0A] text-[#FAFAF7] hover:bg-[#2B2B27]");
export const CLIENT_SECONDARY = cx(CLIENT_BUTTON, "border border-[#cfd0c8] bg-white text-[#0A0A0A] hover:border-[#8b8d84]");
export const CLIENT_PANEL = "rounded-2xl border border-[#dedfd8] bg-white p-5 sm:p-6";

export function VisitFacts({ children }: { children: ReactNode }) {
  return <dl className={cx("flex flex-col gap-4", CLIENT_PANEL)}>{children}</dl>;
}

export function VisitFact({ label, lead = false, children }: { label: string; lead?: boolean; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-[13px] text-[#5F5F5A]">{label}</dt>
      <dd className={lead ? "text-lg font-medium leading-snug tracking-tight text-[#0A0A0A] tabular-nums" : "text-[15px] text-[#0A0A0A]"}>{children}</dd>
    </div>
  );
}

export function DoneMark() {
  return (
    <span className="flex size-12 shrink-0 items-center justify-center rounded-full bg-success-surface text-success-fg">
      <SuccessCheck size="lg" />
    </span>
  );
}

export function StepBar({ step, total, className }: { step: number; total: number; className?: string }) {
  return (
    <span aria-hidden="true" className={cx("flex gap-1.5", className)}>
      {Array.from({ length: total }, (_, index) => (
        <span key={index} className={cx("h-1.5 flex-1 rounded-full", index < step ? "bg-[#0A0A0A]" : "bg-[#dedfd8]")} />
      ))}
    </span>
  );
}
