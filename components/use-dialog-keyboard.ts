"use client";

import { useEffect, useRef, type RefObject } from "react";
import { usePresenceClosing } from "@/components/motion/presence";

export function useDialogKeyboard<
  P extends HTMLElement = HTMLElement,
  F extends HTMLElement = HTMLElement,
>(opts: {
  open: boolean;
  busy?: boolean;
  onClose: () => void;
}): { panelRef: RefObject<P | null>; initialFocusRef: RefObject<F | null> } {
  const { busy = false, onClose } = opts;
  const closing = usePresenceClosing();
  const open = opts.open && !closing;
  const panelRef = useRef<P | null>(null);
  const initialFocusRef = useRef<F | null>(null);
  const openerRef = useRef<Element | null>(null);

  useEffect(() => {
    if (!open) return;
    openerRef.current = document.activeElement;
    const target = initialFocusRef.current ?? panelRef.current;
    target?.focus();
    return () => {
      const opener = openerRef.current;
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (!busy) onClose();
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
      const target = dialogTabTarget(focusables, document.activeElement, e.shiftKey);
      if (target) {
        e.preventDefault();
        target.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, busy, onClose]);

  return { panelRef, initialFocusRef };
}

const FOCUSABLE =
  'a[href],button:not([disabled]),textarea:not([disabled]),input:not([disabled]),select:not([disabled]),details > summary:first-of-type:not([tabindex="-1"]),[tabindex]:not([tabindex="-1"])';

export function dialogTabTarget(
  focusables: readonly HTMLElement[],
  active: Element | null,
  shiftKey: boolean,
): HTMLElement | null {
  if (focusables.length === 0) return null;
  const first = focusables[0]!;
  const last = focusables[focusables.length - 1]!;
  if (!focusables.includes(active as HTMLElement)) return shiftKey ? last : first;
  if (shiftKey && active === first) return last;
  if (!shiftKey && active === last) return first;
  return null;
}
