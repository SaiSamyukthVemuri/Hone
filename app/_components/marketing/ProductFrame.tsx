import type { ReactNode } from "react";

export function ProductFrame({
  children,
  label = "Illustrative product preview",
  className = "",
}: {
  children: ReactNode;
  label?: string;
  className?: string;
}) {
  return (
    <figure
      className={`relative overflow-hidden bg-white ${className}`}
      style={{
        borderRadius: "var(--mk-radius-frame)",
        boxShadow: "var(--mk-shadow-frame)",
        border: "1px solid var(--color-hairline)",
      }}
    >
      {children}
      <figcaption className="border-t border-[color:var(--color-hairline)] px-4 py-2 text-[0.8125rem] text-muted">
        {label}
      </figcaption>
    </figure>
  );
}

export function BrowserFrame({
  children,
  contextLabel = "hone.care",
  label,
  className = "",
}: {
  children: ReactNode;
  contextLabel?: string;
  label?: string;
  className?: string;
}) {
  return (
    <ProductFrame label={label} className={className}>
      <div
        className="flex items-center gap-2 border-b border-[color:var(--color-hairline)] px-4 py-3"
        style={{ background: "var(--color-warm)" }}
        aria-hidden="true"
      >
        <span className="text-[0.75rem] text-muted">{contextLabel}</span>
      </div>
      {children}
    </ProductFrame>
  );
}

export function ProductAnnotation({ children }: { children: ReactNode }) {
  return (
    <p className="text-[0.8125rem] leading-[1.5] text-[color:var(--color-mineral-deep)]">
      <span aria-hidden="true" className="mr-1.5 font-semibold">
        →
      </span>
      {children}
    </p>
  );
}
