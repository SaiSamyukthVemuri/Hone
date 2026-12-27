export type ChartedSessionCandidate = {
  id: string;
  started_at: string;
  record_status?: string | null;
  deleted_at?: string | null;
  appointment_id?: string | null;
  electrolysis_entries?: ReadonlyArray<{ deleted_at?: string | null }> | null;
  laser_entries?: ReadonlyArray<{ deleted_at?: string | null }> | null;
};

export type ChartedBlockRow = { deleted_at?: string | null };

export type ChartedSessionOptions = {
  before?: string | null;
  excludeSessionId?: string | null;
  excludeAppointmentId?: string | null;
  modality?: string | null;
  limit?: number;
};

export const DEFAULT_CHARTED_SESSION_LIMIT = 25;

function liveCount(
  rows: ReadonlyArray<{ deleted_at?: string | null }> | null | undefined,
): number {
  if (!rows) return 0;
  let n = 0;
  for (const r of rows) if (r.deleted_at == null) n += 1;
  return n;
}

function subMillisecond(startedAt: string): number {
  const frac = /T\d{2}:\d{2}:\d{2}\.(\d+)/.exec(startedAt)?.[1] ?? "";
  return Number(frac.slice(3, 9).padEnd(6, "0"));
}

export function compareChartedRecency(
  a: Pick<ChartedSessionCandidate, "id" | "started_at">,
  b: Pick<ChartedSessionCandidate, "id" | "started_at">,
): number {
  const at = new Date(a.started_at).getTime();
  const bt = new Date(b.started_at).getTime();
  const aTimed = Number.isFinite(at);
  const bTimed = Number.isFinite(bt);
  if (aTimed && bTimed && bt !== at) return bt - at;
  if (aTimed !== bTimed) return aTimed ? -1 : 1;
  if (aTimed) {
    const as = subMillisecond(a.started_at);
    const bs = subMillisecond(b.started_at);
    if (as !== bs) return bs - as;
  }
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

export function orderByRecency<
  T extends Pick<ChartedSessionCandidate, "id" | "started_at">,
>(sessions: ReadonlyArray<T>): T[] {
  return [...sessions].sort(compareChartedRecency);
}

function newestFirst<T extends ChartedSessionCandidate>(
  sessions: ReadonlyArray<T>,
): T[] {
  return orderByRecency(sessions);
}

export function isChartedSessionCandidate(
  session: ChartedSessionCandidate,
  opts: ChartedSessionOptions = {},
): boolean {
  if (session.deleted_at != null) return false;
  if (session.record_status === "void") return false;
  if (opts.excludeSessionId && session.id === opts.excludeSessionId) {
    return false;
  }
  if (
    opts.excludeAppointmentId
    && session.appointment_id === opts.excludeAppointmentId
  ) {
    return false;
  }
  if (opts.before) {
    const bound = new Date(opts.before).getTime();
    const at = new Date(session.started_at).getTime();
    if (!(at < bound)) return false;
  }
  if (opts.modality) {
    const m = (session as { modality?: string | null }).modality;
    if (m !== opts.modality) return false;
  }
  return true;
}

export function chartedSessionCandidates<T extends ChartedSessionCandidate>(
  sessions: ReadonlyArray<T>,
  opts: ChartedSessionOptions = {},
): T[] {
  const limit = Math.max(1, opts.limit ?? DEFAULT_CHARTED_SESSION_LIMIT);
  return newestFirst(sessions)
    .filter((s) => isChartedSessionCandidate(s, opts))
    .slice(0, limit);
}

export function hasLiveLaserEntry(entries: ReadonlyArray<{ deleted_at?: string | null }> | null | undefined): boolean {
  return liveCount(entries) > 0;
}

export function hasChartedContent(
  session: ChartedSessionCandidate,
  blocksBySession: ReadonlyMap<string, ReadonlyArray<ChartedBlockRow>>,
): boolean {
  if (liveCount(blocksBySession.get(session.id)) > 0) return true;
  if (liveCount(session.electrolysis_entries) > 0) return true;
  if (liveCount(session.laser_entries) > 0) return true;
  return false;
}

type MadeRow = { created_at: string; deleted_at?: string | null };

// Constraint: null when the chart does not count as charted, so "when" and "whether" never disagree.
export function firstChartedAt(
  session: ChartedSessionCandidate & { electrolysis_entries?: ReadonlyArray<MadeRow> | null; laser_entries?: ReadonlyArray<MadeRow> | null },
  blocksBySession: ReadonlyMap<string, ReadonlyArray<MadeRow>>,
): string | null {
  if (!isChartedSessionCandidate(session) || !hasChartedContent(session, blocksBySession)) return null;
  const live = [blocksBySession.get(session.id), session.electrolysis_entries, session.laser_entries]
    .flatMap((rows) => rows ?? [])
    .filter((r) => r.deleted_at == null);
  return live.reduce<string | null>((first, r) => (first === null || r.created_at < first ? r.created_at : first), null);
}

export function pickNewestChartedSession<T extends ChartedSessionCandidate>(
  sessions: ReadonlyArray<T>,
  blocksBySession: ReadonlyMap<string, ReadonlyArray<ChartedBlockRow>>,
  opts: ChartedSessionOptions = {},
): T | null {
  return (
    chartedSessionCandidates(sessions, opts).find((s) =>
      hasChartedContent(s, blocksBySession),
    ) ?? null
  );
}

export function groupBlocksBySession<T extends { session_id: string }>(
  rows: ReadonlyArray<T>,
): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const row of rows) {
    const bucket = out.get(row.session_id);
    if (bucket) bucket.push(row);
    else out.set(row.session_id, [row]);
  }
  return out;
}
