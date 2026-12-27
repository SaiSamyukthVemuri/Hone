import type { ReactNode } from "react";

import { cx } from "./control-base";

export type StatusTone =
  | "neutral"
  | "info"
  | "success"
  | "warning"
  | "danger";

export const STATUS_TONE: Record<StatusTone, string> = {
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
        "text-[11px] font-medium leading-4",
        STATUS_TONE[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}
