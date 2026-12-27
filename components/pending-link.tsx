"use client";

import Link, { useLinkStatus } from "next/link";

import { spinnerClasses } from "@/components/ui/spinner";
import { useRef, type ComponentProps, type ReactNode } from "react";

import { PRESS_TRANSITION, cx } from "./ui/control-base";

type LinkProps = ComponentProps<typeof Link>;

export type PendingLinkProps = Omit<LinkProps, "className" | "children"> & {
  children: ReactNode;
  className?: string;
  pendingLabel?: string;
};

const MARK = spinnerClasses("sm");
const ASK_AGAIN_MS = 8_000;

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
  const askedAt = useRef(0);
  return (
    <Link
      {...rest}
      // Constraint: Next answers a second press from a page fetched ahead, so the server is not asked again.
      {...(waitingMarkAt && { prefetch: false })}
      onClick={(event) => {
        onClick?.(event);
        if (!waitingMarkAt) return;
        const waiting = event.currentTarget.querySelector("[data-link-pending]") !== null;
        if (waiting && performance.now() - askedAt.current < ASK_AGAIN_MS) event.preventDefault();
        else askedAt.current = performance.now();
      }}
      className={cx("relative", className)}
    >
      {children}
      <PendingScrim pendingLabel={pendingLabel} waitingMarkAt={waitingMarkAt} />
    </Link>
  );
}
