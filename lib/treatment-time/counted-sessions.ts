import {
  hasChartedContent,
  orderByRecency,
  type ChartedBlockRow,
  type ChartedSessionCandidate,
} from "@/lib/sessions/charted-session";

export type CountableSession = ChartedSessionCandidate & {
  blocks?: ReadonlyArray<ChartedBlockRow> | null;
};

export function isChartedForCount(session: CountableSession): boolean {
  return hasChartedContent(session, new Map([[session.id, session.blocks ?? []]]));
}

// Constraint: only uncharted charts newer than every charted one are left out, so no number already shown changes.
export function countedSessionIds(
  sessions: ReadonlyArray<CountableSession>,
  opts: { chartedAnchorId?: string | null } = {},
): Set<string> {
  const counted = new Set<string>();
  let reachedCharted = false;
  for (const s of orderByRecency(sessions)) {
    if (!reachedCharted && (s.id === opts.chartedAnchorId || isChartedForCount(s))) reachedCharted = true;
    if (reachedCharted) counted.add(s.id);
  }
  return counted;
}
