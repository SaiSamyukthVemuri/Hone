import type { ReactNode } from "react";

import { ContentSwap } from "@/components/motion/content-swap";
import type { PublicBookingProgress } from "@/lib/booking/new-client-admission-surface";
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
        <span key={index} className="h-1.5 flex-1 overflow-hidden rounded-full bg-[#dedfd8]">
          <span className={cx("block h-full origin-left bg-[#0A0A0A] transition-transform motion-reduce:transition-none", index < step ? "scale-x-100" : "scale-x-0")} />
        </span>
      ))}
    </span>
  );
}

export function WithProgress({ progress, children }: {
  progress: PublicBookingProgress | null;
  children: ReactNode;
}) {
  if (!progress) return <>{children}</>;
  return (
    <div className="flex flex-col gap-6">
      <p role="status" aria-atomic="true" data-testid="booking-progress"
        className="flex flex-col gap-2 text-[13px] font-medium text-[#5F5F5A]">
        <StepBar step={progress.step} total={progress.total} className="max-w-[320px]" />
        {`Step ${progress.step} of ${progress.total}: ${progress.label}`}
      </p>
      <ContentSwap reveal swapKey={progress.step}>{children}</ContentSwap>
    </div>
  );
}
