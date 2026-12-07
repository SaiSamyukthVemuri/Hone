export type FitSlot = { start: string; end: string };

export function consultationsThatFit(slots: readonly FitSlot[], bufferMinutes: number): number {
  const gapMs = Math.max(0, bufferMinutes) * 60_000;
  const spans = slots
    .map((s) => ({ start: Date.parse(s.start), end: Date.parse(s.end) }))
    .filter((s) => Number.isFinite(s.start) && Number.isFinite(s.end) && s.end > s.start)
    .sort((a, b) => a.end - b.end || a.start - b.start);
  let count = 0;
  let freeFrom = -Infinity;
  for (const s of spans) {
    if (s.start >= freeFrom) {
      count += 1;
      freeFrom = s.end + gapMs;
    }
  }
  return count;
}

export type CapacityEstimate = {
  fit: number;
  outstanding: number;
  open: number;
};

export function estimateCapacity(fit: number, outstanding: number): CapacityEstimate {
  const f = Math.max(0, Math.floor(fit));
  const o = Math.max(0, Math.floor(outstanding));
  return { fit: f, outstanding: o, open: Math.max(0, f - o) };
}

export const CAPACITY_NOTE =
  "Availability can change at any time. Nothing is reserved for an invitation until the person books.";

const appointments = (n: number) => `${n} consultation appointment${n === 1 ? "" : "s"}`;
const people = (n: number) => `${n} more ${n === 1 ? "person" : "people"}`;

export function allowanceHeadline(
  c: CapacityEstimate,
  outstandingScope: "window" | "all" = "window",
): { headline: string; short: string; note: string } {
  const headline = `${appointments(c.fit)} available. You can invite ${people(c.open)}.`;
  const short = `You can invite ${people(c.open)}`;
  const lowerBound =
    outstandingScope === "all"
      ? "These are minimums, and the invitations already out are counted whatever dates they cover."
      : "These are minimums: the count never over-promises but may under-count.";
  return {
    headline,
    short,
    note: `Next 14 days, any day or time. ${lowerBound} Availability can change; invitations don’t reserve appointments.`,
  };
}

export function capacityLines(c: CapacityEstimate, outstandingScope: "window" | "all" = "window"): string[] {
  const lines = [allowanceHeadline(c, outstandingScope).headline];
  if (c.outstanding > 0) {
    lines.push(
      outstandingScope === "all"
        ? `${c.outstanding} invitation${c.outstanding === 1 ? " is" : "s are"} already out and not yet booked (this counts every live invitation, whatever dates it covers), so about ${c.open} more could be offered.`
        : `${c.outstanding} invitation${c.outstanding === 1 ? " is" : "s are"} already out for these dates and not yet booked, so about ${c.open} more could be offered.`,
    );
  }
  lines.push(CAPACITY_NOTE);
  return lines;
}
