type PayPeriod = {
  studioId: string;
  currency: "cad" | "usd";
  start: string;
  end: string;
};

// The owner-authorized reader must attach its studio scope to each frozen statement.
export type PayrollStatement = {
  studio_id: string;
  id: string;
  practitioner_id: string;
  currency: PayPeriod["currency"];
  period_start: string;
  period_end: string;
  due_cents: number;
  finalized_at: string;
  carried_into: string | null;
  payment: { id: string } | null;
};

type PayLine = { practitionerId: string; statementIds: string[]; dueCents: number };
type Preview =
  | { ok: true; period: PayPeriod; lines: PayLine[]; totalCents: number }
  | { ok: false; reason: "invalid-period" | "scope-mismatch" | "invalid-statement" |
      "duplicate" | "split-period" | "overlap" | "overflow" };

function isDay(day: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const value = new Date(day + "T00:00:00Z");
  return Number.isFinite(value.getTime()) && value.toISOString().slice(0, 10) === day;
}

// A preview uses the finalized balance, which already includes adjustments and
// earlier negative carry. It never prorates a statement or creates a payment.
export function previewCommissions(period: PayPeriod, statements: readonly PayrollStatement[]): Preview {
  if (!isDay(period.start) || !isDay(period.end) || period.start > period.end) {
    return { ok: false, reason: "invalid-period" };
  }
  if (!period.studioId.trim() || !["cad", "usd"].includes(period.currency)) {
    return { ok: false, reason: "scope-mismatch" };
  }

  const seen = new Set<string>();
  const selected: PayrollStatement[] = [];
  for (const row of statements) {
    if (row.studio_id !== period.studioId || row.currency !== period.currency) {
      return { ok: false, reason: "scope-mismatch" };
    }
    if (!row.id.trim() || !row.practitioner_id.trim() || !Number.isFinite(Date.parse(row.finalized_at)) ||
        !isDay(row.period_start) || !isDay(row.period_end) || row.period_start > row.period_end ||
        !Number.isSafeInteger(row.due_cents)) {
      return { ok: false, reason: "invalid-statement" };
    }
    if (seen.has(row.id)) return { ok: false, reason: "duplicate" };
    seen.add(row.id);
    if (row.period_end < period.start || row.period_start > period.end) continue;
    if (row.payment !== null || row.carried_into !== null || row.due_cents <= 0) continue;
    if (row.period_start < period.start || row.period_end > period.end) {
      return { ok: false, reason: "split-period" };
    }
    selected.push(row);
  }

  selected.sort((a, b) => a.practitioner_id.localeCompare(b.practitioner_id) ||
    a.period_start.localeCompare(b.period_start));
  const lines: PayLine[] = [];
  let totalCents = 0;
  let previousEnd = "";
  for (const row of selected) {
    let line = lines.at(-1);
    if (!line || line.practitionerId !== row.practitioner_id) {
      line = { practitionerId: row.practitioner_id, statementIds: [], dueCents: 0 };
      lines.push(line);
    } else if (row.period_start <= previousEnd) {
      return { ok: false, reason: "overlap" };
    }
    previousEnd = row.period_end;
    totalCents += row.due_cents;
    if (!Number.isSafeInteger(totalCents)) return { ok: false, reason: "overflow" };
    line.dueCents += row.due_cents;
    line.statementIds.push(row.id);
  }
  return { ok: true, period: { ...period }, lines, totalCents };
}
