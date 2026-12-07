import type { ReactNode } from "react";

import { cx } from "./control-base";

export type SectionLabelTone = "muted" | "inherit";

type Props = {
  children: ReactNode;
  size?: "section" | "caption";
  tone?: SectionLabelTone;
  as?: "span" | "p" | "h2" | "h3" | "h4" | "dt";
  className?: string;
};

const SIZE = {
  section: "text-xs",
  caption: "text-[11px]",
} as const;

export function SectionLabel({
  children,
  size = "section",
  tone = "muted",
  as: Tag = "span",
  className,
}: Props) {
  return (
    <Tag
      className={cx(
        SIZE[size],
        "font-medium uppercase tracking-wider",
        tone === "muted" && "text-fg-muted",
        className,
      )}
    >
      {children}
    </Tag>
  );
}
