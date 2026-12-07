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

function PendingScrim({ pendingLabel }: { pendingLabel: string }) {
  const { pending } = useLinkStatus();
  return (
    <>
      {pending && (
        <span
          data-link-pending="true"
          aria-hidden="true"
          className={cx(
            "pointer-events-none absolute inset-0 rounded-[inherit]",
            "flex items-center justify-center",
            "bg-white/60 dark:bg-neutral-950/60",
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

export function PendingContainerLink({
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
      {children}
      <PendingScrim pendingLabel={pendingLabel} />
    </Link>
  );
}
