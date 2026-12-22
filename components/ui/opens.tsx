import type { ReactNode } from "react";

import { PendingContainerLink } from "@/components/pending-link";

import { cx } from "./control-base";

export type OpensTo = { href: string; onClick?: undefined } | { href?: undefined; onClick?: () => void };

export function Opens({
  href,
  onClick,
  className,
  openClassName,
  children,
  ...rest
}: OpensTo & { className: string; openClassName: string; children: ReactNode; "data-testid"?: string }) {
  if (href !== undefined) {
    return <PendingContainerLink {...rest} href={href} className={cx(className, openClassName)}>{children}</PendingContainerLink>;
  }
  if (onClick) {
    return <button {...rest} type="button" onClick={onClick} className={cx(className, "cursor-pointer text-left", openClassName)}>{children}</button>;
  }
  return <div {...rest} className={className}>{children}</div>;
}
