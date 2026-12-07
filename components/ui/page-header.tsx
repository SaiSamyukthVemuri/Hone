import type { ReactNode } from "react";

import { cx } from "./control-base";

// The page heading, spelled once (UI-R02).
//
// WHY THIS EXISTS
// ---------------
// A census of the authenticated app found the same heading written two
// different ways inside `settings` alone — `text-3xl font-semibold
// tracking-tight` on some pages and `font-[var(--font-fraunces)] text-3xl
// font-bold tracking-tight` on others — and the supporting description written
// with hardcoded `text-neutral-500` rather than the `fg-muted` token that
// exists for it. Every page has a heading; none of them agreed.
//
// This is not an abstraction for naming's sake. Two real surfaces needed it
// before it was written, and the rule it carries — heading, then optional
// description, then an optional action aligned to the baseline — is the
// hierarchy the app already reaches for by hand.
//
// NO "use client". Like Button and Spinner this is markup and classes only, so
// it renders inside a Server Component. #609 guards components/ui/ against a
// visual primitive becoming the reason a clinical page hydrates.
//
// SEMANTIC TOKENS, NOT RAW NEUTRALS. `text-fg` / `text-fg-muted` carry their own
// dark-mode values, so a call site no longer hand-maintains a `dark:` pair per
// heading. That is the single biggest source of surface inconsistency the
// census found.

export type PageHeaderProps = {
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  headingLevel?: 1 | 2 | 3 | 4 | 5 | 6;
  /**
   * Mark the title as the Settings view heading (programmatically focusable,
   * `data-settings-heading`) so the shell can move focus to it after navigation.
   */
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
