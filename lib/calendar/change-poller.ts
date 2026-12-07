export const PROBE_INTERVAL_MS = 1_500;
export const PROBE_BACKOFF_MAX_MS = 60_000;
export const PROBE_TIMEOUT_MS = 8_000;
export const LOOP_WINDOW_MS = 60_000;
export const LOOP_MAX_REFRESHES = 5;
export const LOOP_SUSPEND_MS = 120_000;
export const HOLD_OFF_RECHECK_MS = 500;

export const FINGERPRINT_PATTERN = /^[0-9a-f]{32}$/;

export const UNAUTH_CONFIRM_STRIKES = 3;

export function classifyProbeStatus(
  status: number,
  type?: string,
): "refused" | "unauthenticated" | "transient" | "ok" {
  if (type === "opaqueredirect") return "unauthenticated";
  if (status === 403) return "refused";
  if (status === 401) return "unauthenticated";
  if (status >= 200 && status < 300) return "ok";
  return "transient";
}

export type PollerEnv = {
  visible: boolean;
  online: boolean;
  dialogOpen: boolean;
  editing: boolean;
};

export type ProbeResult =
  | { kind: "ok"; fingerprint: string }
  | { kind: "transient" }
  | { kind: "refused" }
  | { kind: "unauthenticated" };

export type PollerState = {
  baseline: string;
  inFlight: boolean;
  nextProbeAtMs: number;
  consecutiveErrors: number;
  pending: string | null;
  lastHandled: string | null;
  lastServer: string | null;
  refreshTimesMs: number[];
  suspendedUntilMs: number;
  loopLogged: boolean;
  unauthStrikes: number;
  stopped: boolean;
};

export type PollerEvent =
  | { type: "tick"; nowMs: number; env: PollerEnv }
  /** The tab became visible, took focus, or came back online: probe now. */
  | { type: "returned"; nowMs: number; env: PollerEnv }
  | { type: "hidden" }
  /** A new server render arrived carrying its own fingerprint. */
  | { type: "baseline"; fingerprint: string }
  /** `jitter` is a number in [0, 1) supplied by the caller, so this stays deterministic. */
  | { type: "probed"; nowMs: number; env: PollerEnv; result: ProbeResult; jitter: number };

export type PollerEffect =
  | { type: "probe" }
  | { type: "abort" }
  | { type: "refresh" }
  | { type: "log"; code: "change_refresh_loop" };

export function initialPollerState(baseline: string, nowMs: number): PollerState {
  return {
    baseline,
    inFlight: false,
    nextProbeAtMs: nowMs + PROBE_INTERVAL_MS,
    consecutiveErrors: 0,
    pending: null,
    lastHandled: null,
    lastServer: null,
    refreshTimesMs: [],
    suspendedUntilMs: 0,
    loopLogged: false,
    unauthStrikes: 0,
    stopped: false,
  };
}

export function probeBackoffMs(consecutiveErrors: number): number {
  if (consecutiveErrors <= 0) return PROBE_INTERVAL_MS;
  return Math.min(PROBE_BACKOFF_MAX_MS, PROBE_INTERVAL_MS * 2 ** consecutiveErrors);
}

function holdOffClear(env: PollerEnv): boolean {
  return env.visible && env.online && !env.dialogOpen && !env.editing;
}

type Step = { state: PollerState; effects: PollerEffect[] };

function settle(input: PollerState, nowMs: number, env: PollerEnv): Step {
  let state = input;
  const effects: PollerEffect[] = [];
  if (state.stopped) return { state, effects };

  if (state.suspendedUntilMs > 0) {
    if (nowMs < state.suspendedUntilMs) return { state, effects };
    state = { ...state, suspendedUntilMs: 0, refreshTimesMs: [], loopLogged: false };
  }

  if (state.pending !== null && holdOffClear(env)) {
    const recent = state.refreshTimesMs.filter((t) => nowMs - t < LOOP_WINDOW_MS);
    if (recent.length >= LOOP_MAX_REFRESHES) {
      state = { ...state, refreshTimesMs: recent, suspendedUntilMs: nowMs + LOOP_SUSPEND_MS, pending: null, loopLogged: true };
      if (!input.loopLogged) effects.push({ type: "log", code: "change_refresh_loop" });
      return { state, effects };
    }
    effects.push({ type: "refresh" });
    state = { ...state, lastHandled: state.pending, pending: null, refreshTimesMs: [...recent, nowMs] };
  }

  if (!state.inFlight && env.visible && env.online && nowMs >= state.nextProbeAtMs) {
    effects.push({ type: "probe" });
    state = { ...state, inFlight: true };
  }
  return { state, effects };
}

export function stepPoller(state: PollerState, event: PollerEvent): Step {
  switch (event.type) {
    case "tick":
      return settle(state, event.nowMs, event.env);

    case "returned":
      return settle({ ...state, nextProbeAtMs: Math.min(state.nextProbeAtMs, event.nowMs) }, event.nowMs, event.env);

    case "hidden":
      return state.inFlight
        ? { state: { ...state, inFlight: false }, effects: [{ type: "abort" }] }
        : { state, effects: [] };

    case "baseline": {
      const pending = state.pending === event.fingerprint ? null : state.pending;
      const moved = event.fingerprint !== state.baseline;
      const lastHandled = moved ? null : state.lastHandled;
      const fulfilled = moved && (event.fingerprint === state.lastHandled || event.fingerprint === state.lastServer);
      const refreshTimesMs = fulfilled ? state.refreshTimesMs.slice(0, -1) : state.refreshTimesMs;
      return { state: { ...state, baseline: event.fingerprint, pending, lastHandled, refreshTimesMs }, effects: [] };
    }

    case "probed": {
      if (!state.inFlight) return { state, effects: [] };
      let next: PollerState = { ...state, inFlight: false };
      const r = event.result;
      if (r.kind === "refused") {
        return { state: { ...next, stopped: true, pending: null }, effects: [] };
      }
      if (r.kind === "unauthenticated" || r.kind === "transient") {
        const errors = next.consecutiveErrors + 1;
        const strikes = r.kind === "unauthenticated" ? next.unauthStrikes + 1 : 0;
        if (strikes >= UNAUTH_CONFIRM_STRIKES) {
          return { state: { ...next, unauthStrikes: strikes, stopped: true, pending: null }, effects: [] };
        }
        next = { ...next, consecutiveErrors: errors, unauthStrikes: strikes, nextProbeAtMs: event.nowMs + probeBackoffMs(errors) };
        return settle(next, event.nowMs, event.env);
      }
      const wait = Math.round(PROBE_INTERVAL_MS * (0.9 + 0.2 * event.jitter));
      next = { ...next, consecutiveErrors: 0, unauthStrikes: 0, nextProbeAtMs: event.nowMs + wait, lastServer: r.fingerprint };
      if (r.fingerprint === next.baseline) {
        next = { ...next, pending: null };
      } else if (r.fingerprint !== next.lastHandled) {
        next = { ...next, pending: r.fingerprint };
      }
      return settle(next, event.nowMs, event.env);
    }
  }
}

export function nextWakeDelayMs(state: PollerState, nowMs: number, env: PollerEnv): number | null {
  if (state.stopped) return null;
  if (state.suspendedUntilMs > 0) return Math.max(0, state.suspendedUntilMs - nowMs);
  if (!env.visible || !env.online) return null;
  if (state.pending !== null && !holdOffClear(env)) return HOLD_OFF_RECHECK_MS;
  if (state.inFlight) return null;
  return Math.max(0, state.nextProbeAtMs - nowMs);
}
