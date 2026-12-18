export type MultiplexFailReason = "error" | "no_route" | "not_applied" | "panel_gone" | "stale_identity";

export type MultiplexLoadState = {
  phase: "off" | "loading" | "ready" | "failed";
  seq: number;
  want: boolean;
  reason: MultiplexFailReason | null;
};

export type MultiplexLoadEvent =
  | { t: "select" }
  | { t: "undo" }
  | { t: "legacy" }
  | { t: "settled"; token: number; result: "ok" | "no_route" | "error" }
  | { t: "applied"; token: number }
  | { t: "notApplied"; token: number }
  | { t: "panelGone"; token: number }
  | { t: "identityWritten" };

export const MULTIPLEX_LOAD_INITIAL: MultiplexLoadState = { phase: "off", seq: 0, want: false, reason: null };

export const MULTIPLEX_LOAD_FAILED_MESSAGE = "MultiPlex could not be loaded, so nothing was saved. Pick MultiPlex again, or choose another mode.";
export const MULTIPLEX_LOADING_MESSAGE = "Loading MultiPlex…";

export function multiplexLoadStep(s: MultiplexLoadState, e: MultiplexLoadEvent): MultiplexLoadState {
  switch (e.t) {
    case "select":
      if (s.phase === "loading") return s;
      return { phase: "loading", seq: s.seq + 1, want: true, reason: null };
    case "undo":
    case "legacy":
      return { phase: "off", seq: s.seq + 1, want: false, reason: null };
    case "settled":
      if (s.phase !== "loading" || e.token !== s.seq) return s;
      if (e.result === "ok") return s;
      return { ...s, phase: "failed", reason: e.result };
    case "applied":
      if (s.phase !== "loading" || e.token !== s.seq) return s;
      return { ...s, phase: "ready", reason: null };
    case "notApplied":
      if (s.phase !== "loading" || e.token !== s.seq) return s;
      return { ...s, phase: "failed", reason: "not_applied" };
    case "panelGone":
      if (s.phase !== "loading" || e.token !== s.seq) return s;
      return { ...s, phase: "failed", reason: "panel_gone" };
    case "identityWritten":
      if (s.phase !== "loading") return s;
      return { ...s, phase: "failed", reason: "stale_identity" };
  }
}

export function multiplexSaveGate(s: MultiplexLoadState): "open" | "held" | "refused" {
  return s.phase === "loading" ? "held" : s.phase === "failed" ? "refused" : "open";
}
