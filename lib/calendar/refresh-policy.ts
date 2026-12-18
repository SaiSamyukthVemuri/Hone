export const AUTO_REFRESH_INTERVAL_MS = 60_000;
export const FOCUS_REFRESH_MIN_GAP_MS = 15_000;

export type AutoRefreshTrigger = "interval" | "focus";

export type AutoRefreshInputs = {
  trigger: AutoRefreshTrigger;
  visible: boolean;
  online: boolean;
  dialogOpen: boolean;
  editing: boolean;
  nowMs: number;
  lastRefreshMs: number;
};

export function shouldAutoRefresh(i: AutoRefreshInputs): boolean {
  if (!i.visible || !i.online || i.dialogOpen || i.editing) return false;
  const gap = i.nowMs - i.lastRefreshMs;
  if (!Number.isFinite(gap) || gap < 0) return false;
  return gap >= (i.trigger === "interval" ? AUTO_REFRESH_INTERVAL_MS : FOCUS_REFRESH_MIN_GAP_MS);
}
