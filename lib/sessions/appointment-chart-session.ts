// HON-48 (Codex P1 on #1976): which session an appointment's "Chart" link opens.
//
// After a handover the covering practitioner charts in their OWN session: start_session (0241) never reuses a
// session another practitioner authored, and the earlier author's session stays theirs, intact. So the link must
// follow the CURRENT assignee:
//
//   * the assignee's newest session for this appointment, when they have one;
//   * otherwise none, so the link starts the assignee's own session (it never opens the earlier author's);
//   * an UNASSIGNED appointment: the newest session (anyone may chart it);
//   * a COMPLETED visit whose assignee never charted: the newest session, so checkout and the visit summary still
//     find the chart that exists.
//
// PURE. The earlier author's session is still listed separately on the appointment page, read-only for anyone else.

export type AppointmentSessionRow = { id: string; practitionerId: string | null; startedAt: string };

function newest<T extends AppointmentSessionRow>(rows: T[]): T | null {
  let best: T | null = null;
  for (const r of rows) if (!best || r.startedAt > best.startedAt) best = r;
  return best;
}

export function pickChartSession<T extends AppointmentSessionRow>(
  sessions: T[],
  assigneeId: string | null,
  status: string,
): T | null {
  if (assigneeId === null) return newest(sessions);
  const own = newest(sessions.filter((s) => s.practitionerId === assigneeId));
  if (own) return own;
  return status === "completed" ? newest(sessions) : null;
}
