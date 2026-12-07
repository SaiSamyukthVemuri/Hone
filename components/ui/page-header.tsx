import type { ReactNode } from "react";

import { cx } from "./control-base";

export type PageHeaderProps = {
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  headingLevel?: 1 | 2 | 3 | 4 | 5 | 6;
  focusTitle?: boolean;
  className?: string;
};

export function PageHeader({
  title,
  description,
  action,
  headingLevel = 1,
  focusTitle = false,
  className,
}: PageHeaderProps) {
  const Title = `h${headingLevel}` as const;
  return (
    <header
      className={cx(
        "flex flex-wrap items-baseline justify-between gap-x-4 gap-y-2",
        className,
      )}
    >
      <div className="min-w-0">
        <Title
          {...(focusTitle ? { tabIndex: -1, "data-settings-heading": true } : {})}
          className={cx("text-3xl font-semibold tracking-tight text-fg", focusTitle && "outline-hidden")}
        >
          {title}
        </Title>
        {description ? (
          <p className="mt-1 max-w-[65ch] text-sm leading-relaxed text-fg-muted">
            {description}
          </p>
        ) : null}
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </header>
  );
}
