import type { CSSProperties, ElementType, ReactNode } from "react";

export function Reveal({
  children,
  as = "div",
  className = "",
  id,
  style,
}: {
  children: ReactNode;
  as?: "div" | "section" | "li" | "article" | "header";
  className?: string;
  delay?: number;
  immediate?: boolean;
  id?: string;
  style?: CSSProperties;
}) {
  const Tag = as as ElementType;
  return (
    <Tag id={id} className={className} style={style}>
      {children}
    </Tag>
  );
}
