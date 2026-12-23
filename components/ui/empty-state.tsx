import type { ReactNode } from "react";

import { cx } from "./control-base";

export type EmptyStateProps = {
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  headingLevel?: 2 | 3 | 4 | 5 | 6;
  inset?: boolean;
  className?: string;
};

export function EmptyState({
  title,
  description,
  action,
  headingLevel,
  inset = false,
  className,
}: EmptyStateProps) {
  const Title = headingLevel ? (`h${headingLevel}` as const) : "p";
  return (
    <div
      className={cx(
        "flex flex-col items-center gap-2 text-center",
        inset ? "px-2 py-6" : "rounded-lg border border-line bg-surface px-5 py-12",
        className,
      )}
    >
      <Title className="text-sm font-medium text-fg">{title}</Title>
      {description ? (
        <p className="max-w-[48ch] text-sm leading-relaxed text-fg-muted">
          {description}
        </p>
      ) : null}
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  );
}
