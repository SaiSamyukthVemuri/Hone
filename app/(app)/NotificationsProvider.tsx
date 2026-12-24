"use client";

import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  SUMMARY_TIMEOUT_MS,
  classifyProbeStatus,
  initialLivePollerState,
  nextLiveWakeDelayMs,
  parseSummary,
  stepLivePoller,
  type LivePollerEffect,
  type LivePollerEvent,
  type LivePollerState,
  type PollerEnv,
  type ProbeResult,
} from "@/lib/notifications/live-poller";
import { emitFreshNotifications } from "@/lib/sounds/fresh-notifications";
import { NotificationToast } from "./NotificationToast";

const SEEN_KEY = "hone:notifications-seen";
const SUMMARY_URL = "/api/notifications/summary";

export type NotificationsLive = {
  unread: number;
  persistedUnread: number;
  arrivals: readonly string[];
};

const NotificationsContext = createContext<NotificationsLive | null>(null);

export function useNotificationsLive(): NotificationsLive | null {
  return useContext(NotificationsContext);
}

function readSeen(): { viewer: string | null; seen: string[] } {
  try {
    const raw = window.sessionStorage.getItem(SEEN_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (typeof parsed !== "object" || parsed === null) return { viewer: null, seen: [] };
    const { viewer, seen } = parsed as { viewer?: unknown; seen?: unknown };
    return {
      viewer: typeof viewer === "string" ? viewer : null,
      seen: Array.isArray(seen) ? seen.filter((x): x is string => typeof x === "string") : [],
    };
  } catch {
    return { viewer: null, seen: [] };
  }
}

function writeSeen(viewer: string | null, seen: readonly string[]) {
  try {
    window.sessionStorage.setItem(SEEN_KEY, JSON.stringify({ viewer, seen }));
  } catch {
  }
}

function readEnv(): PollerEnv {
  return { visible: document.visibilityState === "visible", online: navigator.onLine, dialogOpen: false, editing: false };
}

async function classify(res: Response): Promise<ProbeResult> {
  const kind = classifyProbeStatus(res.status, res.type);
  if (kind !== "ok") return { kind };
  try {
    const summary = parseSummary(await res.json());
    return summary ? { kind: "ok", summary } : { kind: "transient" };
  } catch {
    return { kind: "transient" };
  }
}

export function NotificationsProvider({
  initialPersistedUnread,
  computedUnread,
  renderRevision,
  children,
}: {
  initialPersistedUnread: number;
  computedUnread: number;
  renderRevision: number;
  children: ReactNode;
}) {
  const [persisted, setPersisted] = useState(initialPersistedUnread);
  const [arrivals, setArrivals] = useState<readonly string[]>([]);

  const feedBaseline = useRef<((n: number, revision: number) => void) | null>(null);

  useEffect(() => {
    const remembered = readSeen();
    let state: LivePollerState = initialLivePollerState(initialPersistedUnread, Date.now(), remembered.seen, remembered.viewer, renderRevision);
    let wake: number | undefined;
    let controller: AbortController | null = null;
    let timeout: number | undefined;
    let disposed = false;

    function publish(prev: LivePollerState, next: LivePollerState) {
      if (next.persistedUnread !== prev.persistedUnread) setPersisted(next.persistedUnread);
      if (next.arrivals !== prev.arrivals) setArrivals(next.arrivals);
      if (next.seen !== prev.seen || next.viewer !== prev.viewer) writeSeen(next.viewer, next.seen);
    }

    function schedule() {
      window.clearTimeout(wake);
      const delay = nextLiveWakeDelayMs(state, Date.now(), readEnv());
      if (delay !== null) wake = window.setTimeout(() => run({ type: "tick", nowMs: Date.now(), env: readEnv() }), delay);
    }

    function run(event: LivePollerEvent) {
      if (disposed) return;
      const prev = state;
      const out = stepLivePoller(state, event);
      state = out.state;
      publish(prev, state);
      for (const effect of out.effects) apply(effect);
      schedule();
    }

    function apply(effect: LivePollerEffect) {
      if (effect.type === "probe") void startProbe(effect.generation);
      else if (effect.type === "arrived") emitFreshNotifications(effect);
      else {
        const c = controller;
        controller = null;
        window.clearTimeout(timeout);
        c?.abort();
      }
    }

    async function startProbe(generation: number) {
      const c = new AbortController();
      controller = c;
      timeout = window.setTimeout(() => c.abort(), SUMMARY_TIMEOUT_MS);
      let result: ProbeResult;
      try {
        const res = await fetch(SUMMARY_URL, { cache: "no-store", credentials: "same-origin", redirect: "manual", signal: c.signal });
        result = await classify(res);
      } catch {
        result = { kind: "transient" };
      }
      window.clearTimeout(timeout);
      if (controller !== c) return;
      controller = null;
      run({ type: "probed", nowMs: Date.now(), env: readEnv(), result, jitter: Math.random(), generation });
    }

    const onVisibility = () => {
      if (document.visibilityState === "visible") run({ type: "returned", nowMs: Date.now(), env: readEnv() });
      else run({ type: "hidden" });
    };
    const onReturn = () => run({ type: "returned", nowMs: Date.now(), env: readEnv() });
    const onOnline = () => run({ type: "returned", nowMs: Date.now(), env: readEnv(), reconnected: true });
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", onReturn);
    window.addEventListener("online", onOnline);
    feedBaseline.current = (n, revision) => run({ type: "baseline", persistedUnread: n, revision });
    schedule();

    return () => {
      disposed = true;
      feedBaseline.current = null;
      window.clearTimeout(wake);
      window.clearTimeout(timeout);
      controller?.abort();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", onReturn);
      window.removeEventListener("online", onOnline);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    setPersisted(initialPersistedUnread);
    feedBaseline.current?.(initialPersistedUnread, renderRevision);
  }, [initialPersistedUnread, renderRevision]);

  const value = useMemo<NotificationsLive>(() => ({ unread: persisted + computedUnread, persistedUnread: persisted, arrivals }), [persisted, computedUnread, arrivals]);
  return (
    <NotificationsContext.Provider value={value}>
      {children}
      <NotificationToast />
    </NotificationsContext.Provider>
  );
}
