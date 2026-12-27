"use client";

import { useEffect, useRef } from "react";
import { isLeavingNavigation } from "@/components/settings/unsaved-changes";

export type ClickLike = {
  defaultPrevented: boolean;
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
};

export const GUARD_INDEX_KEY = "__unsavedGuardIdx";

export function historyDelta(previous: number | null, next: number | null): number {
  if (previous === null || next === null) return -1;
  return next - previous;
}

type NavigationLike = { currentEntry?: { index?: number } | null };

type NavigationApiLike = NavigationLike & {
  addEventListener?: (type: "navigate", listener: (e: Event) => void) => void;
  removeEventListener?: (type: "navigate", listener: (e: Event) => void) => void;
  traverseTo?: (key: string) => unknown;
};
type NavigateEventLike = Event & {
  navigationType?: string;
  hashChange?: boolean;
  destination?: { key?: string };
};

export function currentHistoryIndex(win: {
  navigation?: NavigationLike;
  history: Pick<History, "state">;
}): number | null {
  const fromNavigation = win.navigation?.currentEntry?.index;
  if (typeof fromNavigation === "number" && fromNavigation >= 0) return fromNavigation;
  const stamped = (win.history.state as Record<string, unknown> | null)?.[GUARD_INDEX_KEY];
  return typeof stamped === "number" ? stamped : null;
}

export function shouldInterceptClick(
  dirty: boolean,
  click: ClickLike,
  anchor: Pick<HTMLAnchorElement, "href" | "target" | "download"> | null,
  current: Pick<Location, "origin" | "pathname" | "search">,
): boolean {
  if (!dirty || !anchor) return false;
  if (click.defaultPrevented || click.button !== 0) return false;
  if (click.metaKey || click.ctrlKey || click.shiftKey || click.altKey) return false;
  return isLeavingNavigation(anchor, current);
}

export type Kept = boolean | "without machine";
type OnLeaveAttempt = (proceed: () => void, dirtyCount: number, keptCount: number, machineAgain: boolean) => void;
type Registered = { attempt: { current: OnLeaveAttempt }; isKept: { current: () => Kept } };

const registry = new Map<symbol, Registered>();
let teardown: (() => void) | null = null;

export function registeredGuardCount(): number {
  return registry.size;
}

function askFirst(proceed: () => void) {
  const first = registry.values().next().value as Registered | undefined;
  const kept = [...registry.values()].map((r) => r.isKept.current()).filter(Boolean);
  first?.attempt.current(proceed, registry.size, kept.length, kept.includes("without machine"));
}

export function leaveOrAsk(proceed: () => void): void {
  if (registry.size === 0) proceed();
  else askFirst(proceed);
}

function installCoordinator(): () => void {
  let confirmed = false;
  let confirmedTimer: ReturnType<typeof setTimeout> | undefined;
  function confirmDeparture() {
    confirmed = true;
    clearTimeout(confirmedTimer);
    confirmedTimer = setTimeout(() => {
      confirmed = false;
    }, 2000);
  }
  function onBeforeUnload(e: BeforeUnloadEvent) {
    if (confirmed) return;
    e.preventDefault();
    e.returnValue = "";
  }
  function onClick(e: MouseEvent) {
    const anchor = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
    if (!shouldInterceptClick(true, e, anchor, window.location)) return;
    e.preventDefault();
    e.stopPropagation();
    const href = anchor!.href;
    askFirst(() => {
      confirmDeparture();
      window.location.assign(href);
    });
  }
  let here = currentHistoryIndex(window as never);
  let ownMove = false;
  let ownMoveTimer: ReturnType<typeof setTimeout> | undefined;
  function armOwnMove() {
    ownMove = true;
    clearTimeout(ownMoveTimer);
    ownMoveTimer = setTimeout(() => {
      ownMove = false;
    }, 500);
  }
  function moveHistory(delta: number) {
    if (delta === 0) return;
    armOwnMove();
    window.history.go(delta);
  }
  function onPopState() {
    if (ownMove) {
      ownMove = false;
      clearTimeout(ownMoveTimer);
      here = currentHistoryIndex(window as never) ?? here;
      return;
    }
    const there = currentHistoryIndex(window as never);
    const delta = historyDelta(here, there);
    if (delta === 0) return;
    moveHistory(-delta);
    askFirst(() => {
      confirmDeparture();
      moveHistory(delta);
    });
  }
  if (here === null) {
    try {
      window.history.replaceState({ ...(window.history.state ?? {}), [GUARD_INDEX_KEY]: window.history.length }, "");
      here = currentHistoryIndex(window as never);
    } catch {
    }
  }
  const nav = (window as unknown as { navigation?: NavigationApiLike }).navigation;
  let confirmedTraverse = false;
  let confirmedTraverseTimer: ReturnType<typeof setTimeout> | undefined;
  function onNavigate(e: Event) {
    const ev = e as NavigateEventLike;
    if (ev.navigationType !== "traverse" || !ev.cancelable || ev.hashChange) return;
    if (confirmedTraverse) {
      confirmedTraverse = false;
      return;
    }
    const key = ev.destination?.key;
    if (!key || !nav?.traverseTo) return;
    ev.preventDefault();
    askFirst(() => {
      confirmDeparture();
      confirmedTraverse = true;
      armOwnMove();
      clearTimeout(confirmedTraverseTimer);
      confirmedTraverseTimer = setTimeout(() => {
        confirmedTraverse = false;
      }, 500);
      nav.traverseTo?.(key);
    });
  }
  nav?.addEventListener?.("navigate", onNavigate);
  window.addEventListener("beforeunload", onBeforeUnload);
  document.addEventListener("click", onClick, true);
  window.addEventListener("popstate", onPopState);
  return () => {
    clearTimeout(confirmedTimer);
    clearTimeout(ownMoveTimer);
    clearTimeout(confirmedTraverseTimer);
    nav?.removeEventListener?.("navigate", onNavigate);
    window.removeEventListener("beforeunload", onBeforeUnload);
    document.removeEventListener("click", onClick, true);
    window.removeEventListener("popstate", onPopState);
  };
}

export function useUnsavedGuard(
  dirty: boolean,
  onLeaveAttempt: OnLeaveAttempt,
  isKept: () => Kept = () => false,
): void {
  const attemptRef = useRef(onLeaveAttempt);
  attemptRef.current = onLeaveAttempt;
  const isKeptRef = useRef(isKept);
  isKeptRef.current = isKept;

  useEffect(() => {
    if (!dirty) return;
    const id = Symbol("unsaved-guard");
    registry.set(id, { attempt: attemptRef, isKept: isKeptRef });
    if (!teardown) teardown = installCoordinator();
    return () => {
      registry.delete(id);
      if (registry.size === 0 && teardown) {
        teardown();
        teardown = null;
      }
    };
  }, [dirty]);
}
