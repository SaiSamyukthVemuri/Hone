import type { ReactNode } from "react";

import { PendingContainerLink } from "@/components/pending-link";

import { FOCUS_RING, UI_TRANSITION, cx } from "./control-base";

export type OpensTo = { href: string; onClick?: undefined } | { href?: undefined; onClick?: () => void };

export const OPENS_CARD = cx("hover:border-line-strong hover:shadow-[0_2px_8px_rgb(23_33_31/0.08)] active:bg-surface-sunken", UI_TRANSITION);
export const OPENS_ROW = cx("hover:bg-surface-sunken active:bg-line", UI_TRANSITION);

export function Opens({
  href,
  onClick,
  className,
  openClassName,
  children,
  ...rest
}: OpensTo & { className: string; openClassName: string; children: ReactNode; "data-testid"?: string }) {
  if (href !== undefined) {
    return <PendingContainerLink {...rest} href={href} className={cx(className, openClassName, FOCUS_RING)}>{children}</PendingContainerLink>;
  }
  if (onClick) {
    return <button {...rest} type="button" onClick={onClick} className={cx(className, "cursor-pointer text-left", openClassName, FOCUS_RING)}>{children}</button>;
  }
  return <div {...rest} className={className}>{children}</div>;
}
