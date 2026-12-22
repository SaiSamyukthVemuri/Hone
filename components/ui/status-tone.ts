import type { StatusTone } from "./status-pill";

export const STATUS_TONE = {
  done: "success",
  paid: "success",
  active: "success",
  on_track: "success",

  needs_action: "warning",
  waiting: "warning",
  near_limit: "warning",

  overdue: "danger",
  failed: "danger",
  refused: "danger",
  over_limit: "danger",

  booked: "info",
  information: "info",

  nothing_to_do: "neutral",
  cancelled: "neutral",
  draft: "neutral",
  off: "neutral",
} as const satisfies Record<string, StatusTone>;

export type ProductStatus = keyof typeof STATUS_TONE;
