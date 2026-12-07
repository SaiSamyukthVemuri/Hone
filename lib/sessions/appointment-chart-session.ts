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
