import {
  PROBE_BACKOFF_MAX_MS,
  UNAUTH_CONFIRM_STRIKES,
  classifyProbeStatus,
  type PollerEnv,
} from "@/lib/calendar/change-poller";

export { classifyProbeStatus };
export type { PollerEnv };

export const SUMMARY_INTERVAL_MS = 30_000;
export const SUMMARY_TIMEOUT_MS = 8_000;
export const SUMMARY_MAX_IDS = 20;
export const SEEN_MAX = 200;
export const ARRIVALS_MAX = 50;

export const FRESH_MS = 120_000;
export const LIVE_GAP_MS = 45_000;

export type FreshNotification = { id: string; type: string };
export type Summary = { unread: number; ids: string[]; viewer: string; fresh: FreshNotification[] };
const VIEWER = /^[0-9a-f]{16}$/;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parseFresh(value: unknown, ids: readonly string[]): FreshNotification[] {
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is FreshNotification => typeof v === "object" && v !== null && ids.includes((v as FreshNotification).id) && typeof (v as FreshNotification).type === "string")
    .map(({ id, type }) => ({ id, type }));
}

export function parseSummary(body: unknown): Summary | null {
  if (typeof body !== "object" || body === null) return null;
  const { unread, ids, viewer, fresh } = body as { unread?: unknown; ids?: unknown; viewer?: unknown; fresh?: unknown };
  if (typeof viewer !== "string" || !VIEWER.test(viewer)) return null;
  if (typeof unread !== "number" || !Number.isInteger(unread) || unread < 0) return null;
  if (!Array.isArray(ids) || ids.length > SUMMARY_MAX_IDS || !ids.every((i) => typeof i === "string" && UUID.test(i))) return null;
  return { unread, ids: [...new Set(ids as string[])], viewer, fresh: parseFresh(fresh, ids as string[]) };
}

export type ProbeResult =
  | { kind: "ok"; summary: Summary }
  | { kind: "transient" }
  | { kind: "refused" }
  | { kind: "unauthenticated" };

export type LivePollerState = {
  inFlight: boolean;
  nextProbeAtMs: number;
  consecutiveErrors: number;
  unauthStrikes: number;
  stopped: boolean;
  writing: number;
  revision: number;
  generation: number;
  persistedUnread: number;
  primed: boolean;
  viewer: string | null;
  lastAnswerAtMs: number | null;
  seen: string[];
  arrivals: string[];
  newest: readonly string[];
  ownReads: readonly string[];
  readElsewhere: number;
};

export type LivePollerEvent =
  | { type: "tick"; nowMs: number; env: PollerEnv }
  | { type: "returned"; nowMs: number; env: PollerEnv; reconnected?: boolean }
  | { type: "hidden" }
  | { type: "baseline"; persistedUnread: number; revision: number }
  | { type: "read_started"; count: number; ids?: readonly string[] }
  | { type: "read_settled"; restore: number; nowMs: number; env: PollerEnv }
  | { type: "probed"; nowMs: number; env: PollerEnv; result: ProbeResult; jitter: number; generation: number };

export type LivePollerEffect = { type: "probe"; generation: number } | { type: "abort" } | { type: "arrived"; viewer: string; notifications: FreshNotification[] };

export function initialLivePollerState(
  persistedUnread: number,
  nowMs: number,
  initialSeen: readonly string[] = [],
  initialViewer: string | null = null,
  revision = 0,
): LivePollerState {
  return {
    inFlight: false,
    nextProbeAtMs: nowMs,
    consecutiveErrors: 0,
    unauthStrikes: 0,
    stopped: false,
    writing: 0,
    revision,
    generation: 0,
    persistedUnread,
    primed: false,
    viewer: initialViewer,
    lastAnswerAtMs: null,
    seen: initialSeen.filter((i) => UUID.test(i)).slice(-SEEN_MAX),
    arrivals: [],
    newest: [],
    ownReads: [],
    readElsewhere: 0,
  };
}

export function summaryBackoffMs(consecutiveErrors: number): number {
  if (consecutiveErrors <= 0) return SUMMARY_INTERVAL_MS;
  return Math.min(PROBE_BACKOFF_MAX_MS * 5, SUMMARY_INTERVAL_MS * 2 ** consecutiveErrors);
}

type Step = { state: LivePollerState; effects: LivePollerEffect[] };

function settle(input: LivePollerState, nowMs: number, env: PollerEnv): Step {
  if (input.stopped || input.writing > 0) return { state: input, effects: [] };
  if (!input.inFlight && env.visible && env.online && nowMs >= input.nextProbeAtMs) {
    return { state: { ...input, inFlight: true }, effects: [{ type: "probe", generation: input.generation }] };
  }
  return { state: input, effects: [] };
}

export function applyIds(state: Pick<LivePollerState, "primed" | "seen" | "arrivals">, ids: readonly string[], justCreated: readonly string[] = []) {
  const known = new Set(state.seen);
  const unseen = ids.filter((i) => !known.has(i));
  const seen = [...state.seen, ...unseen].slice(-SEEN_MAX);
  // Constraint: ids are newest first and capped, so an older one can slide in below a known id; it is no arrival.
  const newestKnown = ids.findIndex((i) => known.has(i));
  const fresh = state.primed ? unseen.filter((i) => newestKnown === -1 || ids.indexOf(i) < newestKnown || justCreated.includes(i)) : [];
  return { seen, arrivals: fresh.length ? [...state.arrivals, ...fresh].slice(-ARRIVALS_MAX) : state.arrivals, fresh };
}

export function stepLivePoller(state: LivePollerState, event: LivePollerEvent): Step {
  switch (event.type) {
    case "tick":
      return settle(state, event.nowMs, event.env);
    case "returned":
      return settle({ ...state, lastAnswerAtMs: event.reconnected ? null : state.lastAnswerAtMs, nextProbeAtMs: Math.min(state.nextProbeAtMs, event.nowMs) }, event.nowMs, event.env);
    case "hidden":
      return state.inFlight ? { state: { ...state, inFlight: false }, effects: [{ type: "abort" }] } : { state, effects: [] };
    case "baseline": {
      if (event.revision === state.revision) return { state, effects: [] };
      return {
        state: { ...state, persistedUnread: state.writing > 0 ? state.persistedUnread : event.persistedUnread, revision: event.revision, generation: state.generation + 1, inFlight: false },
        effects: state.inFlight ? [{ type: "abort" }] : [],
      };
    }
    case "read_started":
      return {
        state: { ...state, persistedUnread: Math.max(0, state.persistedUnread - event.count), ownReads: [...state.ownReads, ...(event.ids ?? [])].slice(-SEEN_MAX), writing: state.writing + 1, generation: state.generation + 1, inFlight: false },
        effects: state.inFlight ? [{ type: "abort" }] : [],
      };
    case "read_settled":
      return settle({ ...state, persistedUnread: state.persistedUnread + event.restore, writing: Math.max(0, state.writing - 1), nextProbeAtMs: event.nowMs }, event.nowMs, event.env);
    case "probed": {
      if (!state.inFlight || event.generation !== state.generation) return { state, effects: [] };
      const next: LivePollerState = { ...state, inFlight: false };
      const r = event.result;
      if (r.kind === "refused") return { state: { ...next, stopped: true }, effects: [] };
      if (r.kind === "unauthenticated" || r.kind === "transient") {
        const errors = next.consecutiveErrors + 1;
        const strikes = r.kind === "unauthenticated" ? next.unauthStrikes + 1 : 0;
        if (strikes >= UNAUTH_CONFIRM_STRIKES) return { state: { ...next, unauthStrikes: strikes, stopped: true }, effects: [] };
        return settle({ ...next, lastAnswerAtMs: null, consecutiveErrors: errors, unauthStrikes: strikes, nextProbeAtMs: event.nowMs + summaryBackoffMs(errors) }, event.nowMs, event.env);
      }
      const wait = Math.round(SUMMARY_INTERVAL_MS * (0.9 + 0.2 * event.jitter));
      const sameViewer = next.viewer === r.summary.viewer;
      const base = sameViewer ? next : { ...next, seen: [], arrivals: [], primed: false };
      const applied = applyIds(base, r.summary.ids, r.summary.fresh.map((n) => n.id));
      const live = next.lastAnswerAtMs !== null && event.nowMs - next.lastAnswerAtMs <= LIVE_GAP_MS;
      const arrived = live ? r.summary.fresh.filter((n) => applied.fresh.includes(n.id)) : [];
      const { ids, unread } = r.summary;
      // Constraint: one read while another arrives leaves the number as it was, so the ids decide too.
      const readElsewhere = sameViewer && (unread < next.persistedUnread || next.newest.some((i) => !ids.includes(i) && !next.ownReads.includes(i)));
      const settled = settle(
        {
          ...next,
          consecutiveErrors: 0,
          unauthStrikes: 0,
          nextProbeAtMs: event.nowMs + wait,
          persistedUnread: r.summary.unread,
          primed: true,
          viewer: r.summary.viewer,
          lastAnswerAtMs: event.nowMs,
          seen: applied.seen,
          arrivals: applied.arrivals,
          newest: ids.length === next.newest.length && ids.every((i, n) => i === next.newest[n]) ? next.newest : ids,
          readElsewhere: next.readElsewhere + (readElsewhere ? 1 : 0),
        },
        event.nowMs,
        event.env,
      );
      return arrived.length ? { ...settled, effects: [...settled.effects, { type: "arrived", viewer: r.summary.viewer, notifications: arrived }] } : settled;
    }
  }
}

export function nextLiveWakeDelayMs(state: LivePollerState, nowMs: number, env: PollerEnv): number | null {
  if (state.stopped || state.writing > 0 || state.inFlight || !env.visible || !env.online) return null;
  return Math.max(0, state.nextProbeAtMs - nowMs);
}
