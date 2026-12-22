"use client";

import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Button, type ButtonSize, type ButtonVariant } from "@/components/ui/button";
import { copyText, selectElementText, COPY_FAILED_MESSAGE } from "@/lib/clipboard/copy-text";

type Props = {
  value: string;
  children?: ReactNode;
  label?: string;
  copiedLabel?: string;
  selectTargetId?: string;
  revealOnFail?: boolean;
  ariaLabel?: string;
  variant?: ButtonVariant;
  size?: ButtonSize;
  className?: string;
};

export function CopyButton({
  value,
  children,
  label = "Copy",
  copiedLabel = "Copied",
  selectTargetId,
  revealOnFail,
  ariaLabel,
  variant = "secondary",
  size = "md",
  className,
}: Props) {
  const revealId = useId();
  const buttonId = useId();
  const revealRef = useRef<HTMLInputElement>(null);
  const [announce, setAnnounce] = useState<"idle" | "copied" | "failed">("idle");
  const [revealed, setRevealed] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  function focusCopyButton() {
    requestAnimationFrame(() => document.getElementById(buttonId)?.focus());
  }

  async function onClick() {
    window.clearTimeout(timer.current);
    const ok = await copyText(value);
    setAnnounce(ok ? "copied" : "failed");
    if (ok) {
      setRevealed(false);
      focusCopyButton();
    }
    else {
      if (revealOnFail && !selectTargetId) setRevealed(true);
      requestAnimationFrame(() => selectElementText(selectTargetId ? document.getElementById(selectTargetId) : revealRef.current));
    }
    timer.current = window.setTimeout(() => setAnnounce("idle"), ok ? 1500 : 6000);
  }

  return (
    <>
      <Button id={buttonId} variant={variant} size={size} onClick={onClick} aria-label={ariaLabel} className={className}>
        {children}
        {announce === "copied" ? copiedLabel : label}
      </Button>
      <span role="status" aria-live="polite" className={announce === "failed" ? "basis-full text-xs text-neutral-600 dark:text-neutral-400" : "sr-only"}>
        {announce === "failed" ? COPY_FAILED_MESSAGE : announce === "copied" ? copiedLabel : ""}
      </span>
      {revealed ? (
        <span className="flex basis-full flex-wrap items-center gap-2" data-testid="copy-fallback">
          <input
            ref={revealRef}
            id={revealId}
            readOnly
            value={value}
            aria-label="Text to copy"
            onFocus={(e) => e.currentTarget.select()}
            className="min-w-0 flex-1 rounded-md border border-neutral-300 bg-neutral-50 px-3 py-2 text-sm text-neutral-700 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-300"
          />
          <Button
            variant="quiet"
            size="sm"
            onClick={() => {
              setRevealed(false);
              focusCopyButton();
            }}
          >
            Dismiss
          </Button>
        </span>
      ) : null}
    </>
  );
}
