"use client";

import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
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
import { createLiveStore, type LiveStore, type NotificationsLive as LiveView } from "@/lib/notifications/live-store";
import { emitFreshNotifications } from "@/lib/sounds/fresh-notifications";
import { NotificationToast } from "./NotificationToast";

const SEEN_KEY = "hone:notifications-seen";
const SUMMARY_URL = "/api/notifications/summary";
const SAVE_TIMEOUT_MS = 15_000;

type ReadResult = { ok: boolean };
type SaveRead = <R extends ReadResult>(input: { ids: readonly string[]; all?: boolean; save: () => Promise<R> }) => Promise<R>;
type Machine = {
  unread: () => number;
  run: (event: LivePollerEvent) => void;
};

type Actions = { saveRead: SaveRead; sync: () => void };
export type NotificationsLive = LiveView & Actions;

// Constraint: this value never changes, or React would draw page sections that are still loading again.
const NotificationsContext = createContext<{ store: LiveStore; actions: Actions } | null>(null);

const nothing = () => null;
const noSubscription = () => () => {};

export function useNotificationsLive(): NotificationsLive | null {
  const live = useContext(NotificationsContext);
  const shown = useSyncExternalStore<LiveView | null>(live?.store.subscribe ?? noSubscription, live?.store.get ?? nothing, live?.store.first ?? nothing);
  return live && shown ? { ...shown, ...live.actions } : null;
}

export function useNotificationRead(id: string): boolean {
  const store = useContext(NotificationsContext)?.store;
  return useSyncExternalStore(
    store?.subscribe ?? noSubscription,
    () => store?.get().isRead(id) ?? false,
    () => store?.first().isRead(id) ?? false,
  );
}

export function useNotificationActions(): Actions | null {
  return useContext(NotificationsContext)?.actions ?? null;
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

function inTime<R>(saving: Promise<R>): Promise<R> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("notification_read_timeout")), SAVE_TIMEOUT_MS);
    saving.then(resolve, reject).finally(() => clearTimeout(timer));
  });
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
  viewer,
  initialPersistedUnread,
  computedUnread,
  renderRevision,
  children,
}: {
  viewer: string;
  initialPersistedUnread: number;
  computedUnread: number;
  renderRevision: number;
  children: ReactNode;
}) {
  const [store] = useState(() => createLiveStore(initialPersistedUnread, computedUnread));

  const machine = useRef<Machine | null>(null);
  const tabs = useRef<BroadcastChannel | null>(null);

  useEffect(() => {
    const remembered = readSeen();
    let state: LivePollerState = initialLivePollerState(initialPersistedUnread, Date.now(), remembered.seen, remembered.viewer, renderRevision);
    let wake: number | undefined;
    let controller: AbortController | null = null;
    let timeout: number | undefined;
    let disposed = false;

    function publish(prev: LivePollerState, next: LivePollerState) {
      store.set({ persisted: next.persistedUnread, arrivals: next.arrivals, newest: next.newest, readElsewhere: next.readElsewhere });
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
    machine.current = { unread: () => state.persistedUnread, run };
    schedule();

    return () => {
      disposed = true;
      machine.current = null;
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
    machine.current?.run({ type: "baseline", persistedUnread: initialPersistedUnread, revision: renderRevision });
  }, [initialPersistedUnread, renderRevision]);

  useEffect(() => store.set({ computed: computedUnread }), [store, computedUnread]);

  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel(`hone:notifications-read:${viewer}`);
    tabs.current = channel;
    channel.onmessage = (event: MessageEvent<unknown>) => {
      const ids = Array.isArray(event.data) ? event.data.filter((id): id is string => typeof id === "string") : [];
      store.set(({ readIds }) => ({ readIds: new Set([...readIds, ...ids]) }));
      machine.current?.run({ type: "returned", nowMs: Date.now(), env: readEnv() });
    };
    return () => {
      tabs.current = null;
      channel.close();
    };
  }, [store, viewer]);

  const [value] = useState(() => {
    const saveRead: SaveRead = async ({ ids, all = false, save }) => {
      const unread = machine.current?.unread() ?? 0;
      const count = all ? unread : Math.min(unread, ids.length);
      const settle = (restore: number) => machine.current?.run({ type: "read_settled", restore, nowMs: Date.now(), env: readEnv() });
      const undo = () => {
        store.set(({ readIds }) => ({ readIds: new Set([...readIds].filter((id) => !ids.includes(id))) }));
        settle(count);
      };
      store.set(({ readIds }) => ({ readIds: new Set([...readIds, ...ids]) }));
      machine.current?.run({ type: "read_started", count, ids });
      try {
        const result = await inTime(save());
        if (result.ok) {
          settle(0);
          tabs.current?.postMessage(ids);
        } else undo();
        return result;
      } catch (error) {
        undo();
        throw error;
      }
    };
    const actions: Actions = { saveRead, sync: () => machine.current?.run({ type: "returned", nowMs: Date.now(), env: readEnv() }) };
    return { store, actions };
  });

  return (
    <NotificationsContext.Provider value={value}>
      {children}
      <NotificationToast />
    </NotificationsContext.Provider>
  );
}
