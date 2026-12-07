"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import {
  AUTO_REFRESH_INTERVAL_MS,
  shouldAutoRefresh,
  type AutoRefreshTrigger,
} from "@/lib/calendar/refresh-policy";
import {
  FINGERPRINT_PATTERN,
  classifyProbeStatus,
  PROBE_TIMEOUT_MS,
  initialPollerState,
  nextWakeDelayMs,
  stepPoller,
  type PollerEffect,
  type PollerEnv,
  type PollerEvent,
  type PollerState,
  type ProbeResult,
} from "@/lib/calendar/change-poller";
import type { CalendarView } from "@/lib/calendar/calendar-load-range";

export type ChangeProbeProps = {
  view: CalendarView;
  anchor: string;
  fingerprint: string;
};

function isEditing(): boolean {
  const el = document.activeElement as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable === true;
}

function dialogOpen(): boolean {
  return document.querySelector('[role="dialog"][aria-modal="true"]') !== null;
}

function readEnv(): PollerEnv {
  return {
    visible: document.visibilityState === "visible",
    online: navigator.onLine,
    dialogOpen: dialogOpen(),
    editing: isEditing(),
  };
}

async function classify(res: Response): Promise<ProbeResult> {
  const kind = classifyProbeStatus(res.status, res.type);
  if (kind !== "ok") return { kind };
  try {
    const body = (await res.json()) as { fingerprint?: unknown };
    return typeof body.fingerprint === "string" && FINGERPRINT_PATTERN.test(body.fingerprint)
      ? { kind: "ok", fingerprint: body.fingerprint }
      : { kind: "transient" };
  } catch {
    return { kind: "transient" };
  }
}

export function CalendarAutoRefresh({ probe }: { probe?: ChangeProbeProps }) {
  const router = useRouter();
  const lastRefreshMs = useRef<number>(Date.now());

  useEffect(() => {
    function maybeRefresh(trigger: AutoRefreshTrigger) {
      const nowMs = Date.now();
      const ok = shouldAutoRefresh({
        trigger,
        visible: document.visibilityState === "visible",
        online: navigator.onLine,
        dialogOpen: dialogOpen(),
        editing: isEditing(),
        nowMs,
        lastRefreshMs: lastRefreshMs.current,
      });
      if (!ok) return;
      lastRefreshMs.current = nowMs;
      router.refresh();
    }

    const timer = window.setInterval(() => maybeRefresh("interval"), AUTO_REFRESH_INTERVAL_MS / 4);
    const onVisible = () => {
      if (document.visibilityState === "visible") maybeRefresh("focus");
    };
    const onFocus = () => maybeRefresh("focus");
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onFocus);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onFocus);
    };
  }, [router]);

  const fingerprintRef = useRef<string | null>(probe?.fingerprint ?? null);
  const feedBaseline = useRef<((fingerprint: string) => void) | null>(null);
  const view = probe?.view;
  const anchor = probe?.anchor;

  useEffect(() => {
    if (probe?.fingerprint) {
      fingerprintRef.current = probe.fingerprint;
      feedBaseline.current?.(probe.fingerprint);
    }
  }, [probe?.fingerprint]);

  useEffect(() => {
    if (!view || !anchor || !fingerprintRef.current) return;
    const url = `/api/calendar/change-fingerprint?view=${encodeURIComponent(view)}&anchor=${encodeURIComponent(anchor)}`;
    let state: PollerState = initialPollerState(fingerprintRef.current, Date.now());
    let wake: number | undefined;
    let controller: AbortController | null = null;
    let timeout: number | undefined;
    let disposed = false;

    function schedule() {
      window.clearTimeout(wake);
      const delay = nextWakeDelayMs(state, Date.now(), readEnv());
      if (delay !== null) wake = window.setTimeout(() => run({ type: "tick", nowMs: Date.now(), env: readEnv() }), delay);
    }

    function run(event: PollerEvent) {
      if (disposed) return;
      const out = stepPoller(state, event);
      state = out.state;
      for (const effect of out.effects) apply(effect);
      schedule();
    }

    function apply(effect: PollerEffect) {
      if (effect.type === "probe") void startProbe();
      else if (effect.type === "abort") {
        const c = controller;
        controller = null;
        window.clearTimeout(timeout);
        c?.abort();
      } else if (effect.type === "refresh") {
        lastRefreshMs.current = Date.now();
        router.refresh();
      } else if (effect.type === "log") {
        console.warn("calendar change refresh suspended: the screen kept differing from the server; the 60 s refresh continues");
      }
    }

    async function startProbe() {
      const c = new AbortController();
      controller = c;
      timeout = window.setTimeout(() => c.abort(), PROBE_TIMEOUT_MS);
      let result: ProbeResult;
      try {
        const res = await fetch(url, { cache: "no-store", credentials: "same-origin", redirect: "manual", signal: c.signal });
        result = await classify(res);
      } catch {
        result = { kind: "transient" };
      }
      window.clearTimeout(timeout);
      if (controller !== c) return;
      controller = null;
      run({ type: "probed", nowMs: Date.now(), env: readEnv(), result, jitter: Math.random() });
    }

    const onVisibility = () => {
      if (document.visibilityState === "visible") run({ type: "returned", nowMs: Date.now(), env: readEnv() });
      else run({ type: "hidden" });
    };
    const onReturn = () => run({ type: "returned", nowMs: Date.now(), env: readEnv() });
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", onReturn);
    window.addEventListener("online", onReturn);
    feedBaseline.current = (fingerprint) => run({ type: "baseline", fingerprint });
    schedule();

    return () => {
      disposed = true;
      feedBaseline.current = null;
      window.clearTimeout(wake);
      window.clearTimeout(timeout);
      controller?.abort();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", onReturn);
      window.removeEventListener("online", onReturn);
    };
  }, [view, anchor, router]);

  return null;
}
