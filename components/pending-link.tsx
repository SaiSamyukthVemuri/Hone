"use client";

import Link, { useLinkStatus } from "next/link";

import { spinnerClasses } from "@/components/ui/spinner";
import type { ComponentProps, ReactNode } from "react";

import { PRESS_TRANSITION, cx } from "./ui/control-base";

type LinkProps = ComponentProps<typeof Link>;

export type PendingLinkProps = Omit<LinkProps, "className" | "children"> & {
  children: ReactNode;
  className?: string;
  pendingLabel?: string;
};

const MARK = spinnerClasses("sm");

function PendingStatus({
  pending,
  pendingLabel,
}: {
  pending: boolean;
  pendingLabel: string;
}) {
  return (
    <span role="status" className="sr-only">
      {pending ? pendingLabel : ""}
    </span>
  );
}

function PendingLabel({
  children,
  pendingLabel,
}: {
  children: ReactNode;
  pendingLabel: string;
}) {
  const { pending } = useLinkStatus();
  return (
    <>
      <span
        className={cx(PRESS_TRANSITION, pending && "opacity-0")}
      >
        {children}
      </span>
      {pending && (
        <span
          data-link-pending="true"
          aria-hidden="true"
          className={cx("pointer-events-none absolute inset-0 m-auto", MARK)}
        />
      )}
      <PendingStatus pending={pending} pendingLabel={pendingLabel} />
    </>
  );
}

function PendingScrim({ pendingLabel, waitingMarkAt }: { pendingLabel: string; waitingMarkAt?: string }) {
  const { pending } = useLinkStatus();
  return (
    <>
      {pending && (
        <span
          data-link-pending="true"
          aria-hidden="true"
          className={cx(
            "pointer-events-none absolute flex items-center justify-center",
            waitingMarkAt ?? "inset-0 rounded-[inherit] bg-white/60 dark:bg-neutral-950/60",
          )}
        >
          <span className={MARK} />
        </span>
      )}
      <PendingStatus pending={pending} pendingLabel={pendingLabel} />
    </>
  );
}

export function PendingLink({
  children,
  className,
  pendingLabel = "Opening…",
  ...rest
}: PendingLinkProps) {
  return (
    <Link
      {...rest}
      className={cx("relative", className)}
    >
      <PendingLabel pendingLabel={pendingLabel}>{children}</PendingLabel>
    </Link>
  );
}

// Constraint: a link over clinical words sets waitingMarkAt, so nothing covers them while it opens.
export function PendingContainerLink({
  children,
  className,
  pendingLabel = "Opening…",
  waitingMarkAt,
  onClick,
  ...rest
}: PendingLinkProps & { waitingMarkAt?: string }) {
  return (
    <Link
      {...rest}
      onClick={(event) => {
        onClick?.(event);
        if (waitingMarkAt && event.currentTarget.querySelector("[data-link-pending]")) event.preventDefault();
      }}
      className={cx("relative", className)}
    >
      {children}
      <PendingScrim pendingLabel={pendingLabel} waitingMarkAt={waitingMarkAt} />
    </Link>
  );
}
