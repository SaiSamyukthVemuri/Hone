import type { ReactNode } from "react";

import { cx } from "./control-base";

export type EmptyStateProps = {
  title: ReactNode;
  description: ReactNode;
  action?: ReactNode;
  headingLevel?: 2 | 3 | 4 | 5 | 6;
  className?: string;
};

export function EmptyState({
  title,
  description,
  action,
  headingLevel,
  className,
}: EmptyStateProps) {
  const Title = headingLevel ? (`h${headingLevel}` as const) : "p";
  return (
    <div
      className={cx(
        "flex flex-col items-center gap-2 rounded-lg border border-dashed border-line-strong",
        "bg-surface-sunken px-5 py-12 text-center",
        className,
      )}
    >
      <Title className="text-sm font-medium text-fg">{title}</Title>
      <p className="max-w-[48ch] text-sm leading-relaxed text-fg-muted">
        {description}
      </p>
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  );
}
