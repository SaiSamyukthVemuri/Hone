import { createClient } from "@/lib/supabase/server";
import { dbErrorCode } from "@/lib/logging/error-class";
import { calendarFingerprint } from "./change-fingerprint";
import { calendarLoadRange, type CalendarView } from "./calendar-load-range";

const PAGE_SIZE = 1000;

export async function readCalendarFingerprint(input: {
  studioId: string;
  timezone: string;
  view: CalendarView;
  anchor: string;
}): Promise<string> {
  const { studioId, timezone, view, anchor } = input;
  const { startUtc, endUtc } = calendarLoadRange(view, anchor, timezone);
  const startIso = startUtc.toISOString();
  const endIso = endUtc.toISOString();
  const supabase = await createClient();

  const readAppointments = async () => {
    const rows: Array<{ id: string; updated_at: string | null }> = [];
    let afterId: string | null = null;
    const seen = new Set<string>();
    for (;;) {
      let query = supabase
        .from("appointments")
        .select("id, updated_at", afterId === null ? { count: "exact" } : undefined)
        .eq("studio_id", studioId)
        .gte("starts_at", startIso)
        .lt("starts_at", endIso);
      if (afterId !== null) query = query.gt("id", afterId);
      const { data, error, count } = await query.order("id").range(0, PAGE_SIZE - 1);
      if (error) throw new Error(`Failed to read appointments: ${dbErrorCode(error)}`);
      const got = (data ?? []) as Array<{ id: string; updated_at: string | null }>;
      if (got.length === 0) return rows;
      for (const row of got) {
        if (seen.has(row.id)) throw new Error("Failed to read appointments: repeated row");
        seen.add(row.id);
        rows.push(row);
      }
      // Constraint: only page one can prove completeness with its own exact count. Short pages can be capped.
      if (afterId === null && count === got.length) return rows;
      afterId = got[got.length - 1].id;
    }
  };

  const readTimedBlocks = async () => {
    const { data, error } = await supabase
      .from("studio_timed_blocks")
      .select("id, starts_at, ends_at, category, practitioner_id, updated_at")
      .eq("studio_id", studioId)
      .lt("starts_at", endIso)
      .gt("ends_at", startIso)
      .order("starts_at");
    if (error) throw new Error(`Failed to read timed blocks: ${dbErrorCode(error)}`);
    return (data ?? []) as Array<{
      id: string;
      starts_at: string;
      ends_at: string;
      category: string;
      practitioner_id: string | null;
      updated_at: string | null;
    }>;
  };

  const readBlockouts = async () => {
    const { data, error } = await supabase
      .from("studio_blockouts")
      .select("id, starts_on, ends_on")
      .eq("studio_id", studioId)
      .order("starts_on");
    if (error) throw new Error(`Failed to read blockouts: ${dbErrorCode(error)}`);
    return (data ?? []) as Array<{ id: string; starts_on: string; ends_on: string }>;
  };

  type RuleRef = { id: string; label: string; updated_at: string | null };
  const readOccurrences = async () => {
    const { data, error } = await supabase
      .from("studio_recurring_break_occurrences")
      .select("id, starts_at, ends_at, rule:studio_recurring_break_rules(id, label, updated_at)")
      .eq("studio_id", studioId)
      .lt("starts_at", endIso)
      .gt("ends_at", startIso)
      .order("starts_at");
    if (error) throw new Error(`Failed to read break occurrences: ${dbErrorCode(error)}`);
    return ((data ?? []) as unknown as Array<{
      id: string;
      starts_at: string;
      ends_at: string;
      rule: RuleRef | RuleRef[] | null;
    }>).map((row) => ({ ...row, rule: Array.isArray(row.rule) ? (row.rule[0] ?? null) : row.rule }));
  };

  const [appointments, timedBlocks, blockouts, occurrences] = await Promise.all([
    readAppointments(),
    readTimedBlocks(),
    readBlockouts(),
    readOccurrences(),
  ]);
  return calendarFingerprint({ appointments, timedBlocks, blockouts, occurrences });
}
