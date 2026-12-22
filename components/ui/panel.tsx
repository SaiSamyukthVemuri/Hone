import type { ReactNode } from "react";

import { cx } from "./control-base";

export function Panel({
  title,
  aside,
  headingLevel = 2,
  children,
  className,
}: {
  title: string;
  aside?: ReactNode;
  headingLevel?: 2 | 3 | 4;
  children: ReactNode;
  className?: string;
}) {
  const Title = `h${headingLevel}` as const;
  return (
    <section className={cx("flex min-w-0 flex-col gap-3 rounded-xl border border-line bg-surface p-4", className)} aria-label={title}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <Title className="text-sm font-semibold">{title}</Title>
        {aside ? <div className="text-xs text-fg-muted">{aside}</div> : null}
      </div>
      {children}
    </section>
  );
}
