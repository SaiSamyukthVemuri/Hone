import type { ReactNode } from "react";

import { PendingLink } from "@/components/pending-link";

import { Button, buttonClasses } from "./button";
import { cx } from "./control-base";
import { SuccessCheck } from "./success-check";

type Retry = { onRetry: () => void; pending?: boolean; href?: undefined } | { href: string; onRetry?: undefined };

function Glyph({ path, className }: { path: string; className: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className={cx("shrink-0", className)}>
      <path d={path} />
    </svg>
  );
}

export function ErrorState({ title, description, retry, retryLabel = "Try again", className }: { title: ReactNode; description?: ReactNode; retry?: Retry; retryLabel?: string; className?: string }) {
  return (
    <div role="alert" className={cx("flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg bg-danger-surface px-4 py-3 text-sm text-danger-fg", className)}>
      <span className="flex min-w-0 flex-[1_1_16rem] items-start gap-2">
        <Glyph path="M8 4.5v4M8 11.5v.01M8 1.5a6.5 6.5 0 1 1 0 13 6.5 6.5 0 0 1 0-13" className="mt-0.5 size-4" />
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="font-medium">{title}</span>
          {description ? <span>{description}</span> : null}
        </span>
      </span>
      {!retry ? null : retry.href !== undefined ? (
        <PendingLink href={retry.href} className={buttonClasses({ size: "sm" })}>{retryLabel}</PendingLink>
      ) : (
        <Button size="sm" pending={retry.pending} onClick={retry.onRetry}>{retryLabel}</Button>
      )}
    </div>
  );
}

export function SuccessState({ title, description, action, mark, size = "inline", className }: { title: ReactNode; description?: ReactNode; action?: ReactNode; mark?: ReactNode; size?: "inline" | "page"; className?: string }) {
  const page = size === "page";
  const tick = mark ?? <SuccessCheck size={page ? "lg" : "sm"} />;
  return (
    <div role="status" className={cx("text-sm", page ? "flex flex-col items-center gap-3 px-5 py-10 text-center" : "flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg bg-success-surface px-4 py-3 text-success-fg", className)}>
      {page ? <span className="flex size-12 items-center justify-center rounded-full bg-success-surface text-success-fg">{tick}</span> : null}
      <span className={cx("flex min-w-0 gap-2", page ? "flex-col items-center" : "flex-[1_1_16rem] items-start")}>
        {page ? null : <span className="mt-0.5 flex">{tick}</span>}
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className={cx("font-medium", page && "text-base text-fg")}>{title}</span>
          {description ? <span className={page ? "text-fg-muted" : undefined}>{description}</span> : null}
        </span>
      </span>
      {action ? <span>{action}</span> : null}
    </div>
  );
}
