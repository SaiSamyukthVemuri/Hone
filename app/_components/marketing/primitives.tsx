import Link from "next/link";
import type { CSSProperties, ReactNode } from "react";
import { MK_FONT_DISPLAY } from "./tokens";
import { MarketingAnalytics } from "./MarketingAnalytics";
import { PrivacyNotice } from "@/app/_components/PrivacyNotice";
import { BackToTop, BACK_TO_TOP_TARGET_ID } from "./BackToTop";
import { marketingSans } from "./fonts";

const displayStyle = (
  clamp: string,
  extra?: CSSProperties,
): CSSProperties => ({
  fontFamily: MK_FONT_DISPLAY,
  fontSize: clamp,
  fontWeight: 600,
  lineHeight: 1.1,
  letterSpacing: "-0.02em",
  ...extra,
});

export function MarketingSurface({
  children,
  className = "",
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      id={BACK_TO_TOP_TARGET_ID}
      tabIndex={-1}
      className={`marketing-surface min-h-screen outline-none ${marketingSans.variable} ${className}`}
    >
      {children}
      <BackToTop />
      <MarketingAnalytics />
      <PrivacyNotice />
    </div>
  );
}

export function Container({
  children,
  className = "",
  size = "default",
}: {
  children: ReactNode;
  className?: string;
  size?: "default" | "prose" | "wide";
}) {
  const shell = size === "prose" ? "mk-shell-reading" : "mk-shell";
  return <div className={`${shell} ${className}`}>{children}</div>;
}

type Tone = "paper" | "warm" | "band";

export function Section({
  children,
  id,
  tone = "paper",
  className = "",
}: {
  children: ReactNode;
  id?: string;
  tone?: Tone;
  className?: string;
}) {
  const toneClass =
    tone === "band"
      ? "bg-band text-paper"
      : tone === "warm"
        ? "bg-warm text-ink"
        : "bg-paper text-ink";
  return (
    <section
      id={id}
      className={`${toneClass} py-[var(--mk-section-pad)] ${className}`}
      data-tone={tone}
    >
      {children}
    </section>
  );
}

export function Eyebrow({
  children,
  onBand = false,
  className = "",
}: {
  children: ReactNode;
  onBand?: boolean;
  className?: string;
}) {
  return (
    <p
      className={`text-[0.9375rem] font-medium leading-[1.4] ${
        onBand ? "text-[color:var(--color-onband-muted)]" : "text-mineral"
      } ${className}`}
    >
      {children}
    </p>
  );
}

export const TYPE_SCALE = {
  display: "clamp(2.125rem, 1.6rem + 1.75vw, 3.25rem)",
  title: "clamp(1.75rem, 1.45rem + 1.25vw, 2.5rem)",
  subtitle: "clamp(1.125rem, 1.06rem + 0.3vw, 1.3125rem)",
} as const;

export function Display({
  children,
  className = "",
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <h1
      className={`text-balance ${className}`}
      style={displayStyle(TYPE_SCALE.display, { lineHeight: 1.1, letterSpacing: "-0.022em" })}
    >
      {children}
    </h1>
  );
}

export function Title({
  children,
  as = "h2",
  className = "",
}: {
  children: ReactNode;
  as?: "h2" | "h3";
  className?: string;
}) {
  const Tag = as;
  return (
    <Tag
      className={`text-balance ${className}`}
      style={displayStyle(TYPE_SCALE.title, {
        lineHeight: 1.14,
        letterSpacing: "-0.018em",
      })}
    >
      {children}
    </Tag>
  );
}

export function Subtitle({
  children,
  as = "h3",
  className = "",
}: {
  children: ReactNode;
  as?: "h2" | "h3" | "h4";
  className?: string;
}) {
  const Tag = as;
  return (
    <Tag
      className={`text-balance ${className}`}
      style={displayStyle(TYPE_SCALE.subtitle, {
        lineHeight: 1.3,
        letterSpacing: "-0.01em",
      })}
    >
      {children}
    </Tag>
  );
}

export function Lede({
  children,
  onBand = false,
  className = "",
}: {
  children: ReactNode;
  onBand?: boolean;
  className?: string;
}) {
  return (
    <p
      className={`text-pretty text-[1.0625rem] leading-[1.55] sm:text-[1.125rem] ${
        onBand ? "text-[color:var(--color-onband-muted)]" : "text-muted"
      } ${className}`}
    >
      {children}
    </p>
  );
}

export function Hairline({
  className = "",
  strong = false,
}: {
  className?: string;
  strong?: boolean;
}) {
  return (
    <div
      role="separator"
      aria-hidden="true"
      className={className}
      style={{
        height: 1,
        backgroundColor: strong
          ? "var(--color-hairline-strong)"
          : "var(--color-hairline)",
      }}
    />
  );
}

export function Chip({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex items-center rounded-full bg-wash px-3 py-1 text-[0.8125rem] font-medium text-[color:var(--color-mineral-deep)]">
      {children}
    </span>
  );
}

type CTAVariant = "primary" | "secondary" | "outline";

export function CTAButton({
  href,
  children,
  variant = "primary",
  onBand = false,
  event,
  className = "",
}: {
  href: string;
  children: ReactNode;
  variant?: CTAVariant;
  onBand?: boolean;
  event?: string;
  className?: string;
}) {
  const base = `inline-flex min-h-11 items-center justify-center gap-2 rounded-[8px] text-[0.9375rem] font-semibold transition-colors duration-[var(--hone-duration-ui)] focus-visible:outline-2 focus-visible:outline-offset-2 ${
    onBand ? "focus-visible:outline-[color:var(--color-paper)]" : "focus-visible:outline-[color:var(--color-mineral)]"
  }`;
  const variantClass =
    variant === "primary"
      ? "bg-mineral px-5 text-paper hover:bg-[color:var(--color-mineral-deep)]"
      : variant === "outline"
        ? "border border-[color:var(--color-hairline-strong)] bg-transparent px-4 text-ink hover:border-[color:var(--color-muted)] hover:bg-warm"
        : onBand
          ? "px-1 text-paper underline decoration-[color:var(--color-onband-muted)] underline-offset-[6px] hover:decoration-paper"
          : "px-1 text-ink underline decoration-[color:var(--color-hairline-strong)] underline-offset-[6px] hover:decoration-[color:var(--color-ink)]";
  return (
    <Link
      href={href}
      data-event={event}
      className={`${base} ${variantClass} ${className}`}
    >
      {children}
    </Link>
  );
}
