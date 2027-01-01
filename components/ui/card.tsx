import type { ReactNode } from "react";

import { INTERACTIVE_CARD, cx } from "./control-base";

export type CardTone = "default" | "sunken";

const TONE: Record<CardTone, string> = {
  default: "bg-surface border-line",
  sunken: "bg-surface-sunken border-line",
};

export type CardProps = {
  children: ReactNode;
  tone?: CardTone;
  padded?: boolean;
  interactive?: boolean;
  className?: string;
  as?: "div" | "section" | "ul" | "li" | "article";
  "aria-label"?: string;
  id?: string;
};

export function Card({
  children,
  tone = "default",
  padded = true,
  interactive = false,
  className,
  as: Tag = "div",
  ...rest
}: CardProps) {
  return (
    <Tag
      {...rest}
      className={cx(
        "rounded-lg border",
        TONE[tone],
        padded && "px-5 py-4",
        interactive && cx("relative", INTERACTIVE_CARD),
        className,
      )}
    >
      {children}
    </Tag>
  );
}
