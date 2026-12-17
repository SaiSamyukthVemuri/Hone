import type { ReactNode } from "react";

import { cx } from "./control-base";

export type StatusTone =
  | "neutral"
  | "info"
  | "success"
  | "warning"
  | "danger";

const TONE: Record<StatusTone, string> = {
  neutral: "bg-status-neutral-surface text-status-neutral-fg",
  info: "bg-info-surface text-info-fg",
  success: "bg-success-surface text-success-fg",
  warning: "bg-warning-surface text-warning-fg",
  danger: "bg-danger-surface text-danger-fg",
};

type Props = {
  children: ReactNode;
  tone?: StatusTone;
  className?: string;
};

export function StatusPill({ children, tone = "neutral", className }: Props) {
  return (
    <span
      className={cx(
        "inline-flex h-fit flex-none items-center rounded-full px-2 py-0.5",
        "text-[10px] font-medium uppercase tracking-wider",
        TONE[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}
