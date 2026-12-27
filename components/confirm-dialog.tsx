"use client";

import { useEffect, useId, useRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import { Presence, usePresenceClosing } from "@/components/motion/presence";
import { buttonClasses } from "@/components/ui/button";

export type ConfirmDialogProps = {
  open: boolean;
  title: string;
  description: string;
  children?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  busyLabel?: string;
  tone?: "default" | "danger";
  pending?: boolean;
  error?: string | null;
  confirmNote?: string;
  confirmProps?: Pick<ButtonHTMLAttributes<HTMLButtonElement>, "aria-disabled" | "aria-describedby" | "onPointerDown" | "onKeyDown">;
  onConfirm?: () => void;
  onCancel: () => void;
};

const FOCUSABLE =
  'a[href],button:not([disabled]),textarea:not([disabled]),input:not([disabled]),select:not([disabled]),[tabindex]:not([tabindex="-1"])';

function WhileOpen({ children }: { children: (answering: boolean) => ReactNode }) {
  return children(!usePresenceClosing());
}

const LEAVING = { "data-testid": undefined, onClick: undefined };

function BusyLabel({ pending, label, busyLabel }: { pending: boolean; label: string; busyLabel: string }) {
  return (
    <span data-reserve={pending ? label : busyLabel} className="inline-grid justify-items-center after:invisible after:h-0 after:overflow-hidden after:content-[attr(data-reserve)]">
      {pending ? busyLabel : label}
    </span>
  );
}

export function ConfirmDialog({
  open,
  title,
  description,
  children,
  confirmLabel,
  cancelLabel = "Cancel",
  busyLabel,
  tone = "default",
  pending = false,
  error = null,
  confirmNote,
  confirmProps,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const titleId = useId();
  const descId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const choicesRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<Element | null>(null);
  const outerClosing = usePresenceClosing();
  const live = open && !outerClosing;

  useEffect(() => {
    if (!live) return;
    openerRef.current = document.activeElement;
    const firstChoice = choicesRef.current?.querySelector<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled)');
    if (firstChoice) firstChoice.focus();
    else confirmRef.current?.focus();
    return () => {
      const opener = openerRef.current;
      if (opener instanceof HTMLElement) opener.focus({ preventScroll: true });
    };
  }, [live]);

  useEffect(() => {
    if (!live) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (!pending) onCancel();
        return;
      }
      if (e.key !== "Tab") return;
      const panel = panelRef.current;
      if (!panel) return;
      const focusables = Array.from(
        panel.querySelectorAll<HTMLElement>(FOCUSABLE),
      ).filter((el) => el.offsetParent !== null);
      if (focusables.length === 0) {
        e.preventDefault();
        panel.focus();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [live, pending, onCancel]);

  return (
    <Presence open={open} returnFocus={false}>
      <WhileOpen>{(answering) => (
      <div
        className="fixed inset-0 z-50 flex items-end justify-center p-0 sm:items-center sm:p-4"
        onMouseDown={(e) => {
          if (answering && e.target === e.currentTarget && !pending) onCancel();
        }}
      >
        <div
          aria-hidden="true"
          data-motion="backdrop"
          className="absolute inset-0 bg-black/40"
        />
        <div
          ref={panelRef}
          role="alertdialog"
          aria-modal="true"
          aria-labelledby={titleId}
          aria-describedby={descId}
          aria-busy={pending || undefined}
          tabIndex={-1}
          data-testid="confirm-dialog"
          {...(answering ? null : LEAVING)}
          data-motion="sheet"
          className="relative flex max-h-[90dvh] w-full max-w-md flex-col overflow-hidden rounded-t-2xl bg-white shadow-xl outline-none dark:bg-neutral-950 sm:rounded-2xl"
        >
          <div className="shrink-0 px-5 pt-5">
            <h2 id={titleId} className="text-lg font-semibold">
              {title}
            </h2>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-3">
            <p id={descId} className="text-sm text-neutral-700 dark:text-neutral-300">
              {description}
            </p>
            {children && <div ref={choicesRef}>{children}</div>}
            {error && (
              <p
                role="alert"
                className="mt-3 text-sm text-red-700 dark:text-red-400"
              >
                {error}
              </p>
            )}
          </div>

          {confirmNote !== undefined && <p role="status" className="shrink-0 px-5 text-sm">{confirmNote}</p>}

          <div className="flex shrink-0 flex-col-reverse gap-2 px-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] pt-3 sm:flex-row sm:justify-end">
            <button
              type="button"
              onClick={onCancel}
              disabled={pending}
              data-testid="confirm-dialog-cancel"
              {...(answering ? null : LEAVING)}
              className={buttonClasses({ className: "shrink-0 whitespace-nowrap" })}
            >
              {cancelLabel}
            </button>
            {confirmLabel !== undefined && <button
              ref={confirmRef}
              type="button"
              onClick={onConfirm}
              disabled={pending}
              data-testid="confirm-dialog-confirm"
              {...confirmProps}
              {...(answering ? null : LEAVING)}
              className={buttonClasses({ variant: tone === "danger" ? "danger" : "primary", className: confirmProps ? "aria-disabled:cursor-not-allowed aria-disabled:opacity-50" : "" })}
            >
              <BusyLabel pending={pending} label={confirmLabel} busyLabel={busyLabel ?? "Working…"} />
            </button>}
          </div>
        </div>
      </div>
      )}</WhileOpen>
    </Presence>
  );
}
