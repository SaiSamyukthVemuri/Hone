"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useRouter } from "next/navigation";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { NAVIGATION_HELD_EVENT } from "@/lib/navigation/held-event";

export const UNSAVED_CHANGES_MESSAGE = "You have unsaved changes. If you leave, they will be lost.";

type Guard = {
  setDirty: (key: string, dirty: boolean) => void;
  isDirty: () => boolean;
};

const NOOP: Guard = { setDirty: () => undefined, isDirty: () => false };
const GuardContext = createContext<Guard>(NOOP);

export function isLeavingNavigation(
  anchor: Pick<HTMLAnchorElement, "href" | "target" | "download">,
  current: Pick<Location, "origin" | "pathname" | "search">,
): boolean {
  if (anchor.download) return false;
  if (anchor.target && anchor.target !== "_self") return false;
  let url: URL;
  try {
    url = new URL(anchor.href, current.origin);
  } catch {
    return false;
  }
  if (url.origin !== current.origin) return false;
  return url.pathname !== current.pathname || url.search !== current.search;
}

export function UnsavedChangesProvider({
  children,
  onHold,
  onStay,
}: {
  children: ReactNode;
  onHold?: (anchor: HTMLAnchorElement) => void;
  onStay?: (anchor: HTMLAnchorElement | null) => void;
}) {
  const heldAnchor = useRef<HTMLAnchorElement | null>(null);
  const dirtyKeys = useRef(new Set<string>());
  const router = useRouter();
  const [leaving, setLeaving] = useState<string | null>(null);
  const onHoldRef = useRef(onHold);
  onHoldRef.current = onHold;

  const setDirty = useCallback((key: string, dirty: boolean) => {
    if (dirty) dirtyKeys.current.add(key);
    else dirtyKeys.current.delete(key);
  }, []);

  useEffect(() => {
    function onBeforeUnload(e: BeforeUnloadEvent) {
      if (dirtyKeys.current.size === 0) return;
      e.preventDefault();
      e.returnValue = "";
    }
    function onClick(e: MouseEvent) {
      if (dirtyKeys.current.size === 0) return;
      if (e.defaultPrevented || e.button !== 0) return;
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const target = e.target as Element | null;
      const anchor = target?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!anchor) return;
      if (!isLeavingNavigation(anchor, window.location)) return;
      e.preventDefault();
      e.stopPropagation();
      window.dispatchEvent(new CustomEvent(NAVIGATION_HELD_EVENT, { detail: e }));
      heldAnchor.current = anchor;
      onHoldRef.current?.(anchor);
      setLeaving(anchor.href);
    }
    window.addEventListener("beforeunload", onBeforeUnload);
    document.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      document.removeEventListener("click", onClick, true);
    };
  }, []);

  const isDirty = useCallback(() => dirtyKeys.current.size > 0, []);

  const value = useMemo<Guard>(() => ({ setDirty, isDirty }), [setDirty, isDirty]);
  function leave() {
    const href = leaving;
    setLeaving(null);
    if (!href) return;
    const url = new URL(href, window.location.origin);
    router.push(`${url.pathname}${url.search}${url.hash}`);
  }

  return (
    <GuardContext.Provider value={value}>
      {children}
      <ConfirmDialog
        open={leaving !== null}
        title="Leave without saving?"
        description={UNSAVED_CHANGES_MESSAGE}
        confirmLabel="Leave"
        cancelLabel="Stay"
        onConfirm={leave}
        onCancel={() => {
          setLeaving(null);
          onStay?.(heldAnchor.current);
        }}
      />
    </GuardContext.Provider>
  );
}

export function useHasUnsavedChanges(): () => boolean {
  return useContext(GuardContext).isDirty;
}

export function useUnsavedChangesGuard(key: string, dirty: boolean): void {
  const { setDirty } = useContext(GuardContext);
  useEffect(() => {
    setDirty(key, dirty);
    return () => setDirty(key, false);
  }, [key, dirty, setDirty]);
}
