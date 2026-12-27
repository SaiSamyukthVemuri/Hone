import { addDays, localDateString } from "@/lib/booking/tz";
import { displayRecurringBreakLabel, TIMED_BLOCK_LABEL } from "./calendar-format";
import { calendarBlockScopeLabel, type BlockScopeNames } from "@/lib/calendar/block-scope";

export type MonthDayBlocked = {
  fullDay: boolean;
  fullDayReason: string | null;
  labels: string[];
};

type ClosedDayLookup = (date: string) => boolean;

export function groupMonthBlockedByDate(
  blockouts: ReadonlyArray<{
    starts_on: string;
    ends_on: string;
    reason: string | null;
  }>,
  timedBlocks: ReadonlyArray<{ starts_at: string; category: string; practitioner_id?: string | null }>,
  recurringOccurrences: ReadonlyArray<{
    starts_at: string;
    rule: { label: string } | null;
    practitioner_id?: string | null;
  }>,
  tz: string,
  isClosedDate: ClosedDayLookup,
  scopeNames?: BlockScopeNames,
  visible?: { start: string; endExclusive: string },
): Map<string, MonthDayBlocked> {
  const byDate = new Map<string, MonthDayBlocked>();
  const ensure = (date: string): MonthDayBlocked => {
    let row = byDate.get(date);
    if (!row) {
      row = { fullDay: false, fullDayReason: null, labels: [] };
      byDate.set(date, row);
    }
    return row;
  };
  const addLabel = (row: MonthDayBlocked, base: string, practitionerId: string | null | undefined) => {
    const label = scopeNames ? `${base} · ${calendarBlockScopeLabel(practitionerId, scopeNames)}` : base;
    if (!row.labels.includes(label)) row.labels.push(label);
  };

  for (const b of blockouts) {
    const start = visible && b.starts_on < visible.start ? visible.start : b.starts_on;
    for (let d = start; d <= b.ends_on && (!visible || d < visible.endExclusive); d = addDays(d, 1)) {
      const row = ensure(d);
      row.fullDay = true;
      if (row.fullDayReason == null) row.fullDayReason = b.reason;
    }
  }
  for (const tb of timedBlocks) {
    const date = localDateString(new Date(tb.starts_at), tz);
    addLabel(ensure(date), TIMED_BLOCK_LABEL[tb.category] ?? "Unavailable", tb.practitioner_id);
  }
  for (const occ of recurringOccurrences) {
    const date = localDateString(new Date(occ.starts_at), tz);
    if (isClosedDate(date)) continue;
    addLabel(ensure(date), displayRecurringBreakLabel(occ.rule?.label), occ.practitioner_id);
  }
  return byDate;
}
