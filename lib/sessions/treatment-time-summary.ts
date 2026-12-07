import type { SessionBlock } from "@/lib/types/database";

export type TreatmentTimeBlock = Pick<
  SessionBlock,
  "minutes_performed" | "started_at" | "ended_at" | "deleted_at"
>;

export type TreatmentTimeSummary = {
  areaCount: number;
  areasWithMinutes: number;
  recordedMinutes: number;
  overlapRecorded: boolean;
};

function interval(b: TreatmentTimeBlock): [number, number] | null {
  if (!b.started_at || !b.ended_at) return null;
  const s = Date.parse(b.started_at);
  const e = Date.parse(b.ended_at);
  if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) return null;
  return [s, e];
}

export function summarizeTreatmentTime(
  blocks: ReadonlyArray<TreatmentTimeBlock>,
): TreatmentTimeSummary {
  const live = blocks.filter((b) => b.deleted_at == null);
  let areasWithMinutes = 0;
  let recordedMinutes = 0;
  for (const b of live) {
    const m = b.minutes_performed;
    if (typeof m === "number" && Number.isFinite(m) && m >= 0) {
      areasWithMinutes += 1;
      recordedMinutes += m;
    }
  }

  const intervals = live
    .map(interval)
    .filter((i): i is [number, number] => i !== null)
    .sort((a, b) => a[0] - b[0]);
  let overlapRecorded = false;
  for (let i = 1; i < intervals.length; i++) {
    if (intervals[i][0] < intervals[i - 1][1]) {
      overlapRecorded = true;
      break;
    }
  }

  return {
    areaCount: live.length,
    areasWithMinutes,
    recordedMinutes,
    overlapRecorded,
  };
}

export function formatMinutes(total: number): string {
  if (total < 60) return `${total} min`;
  const h = Math.floor(total / 60);
  const m = total % 60;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}
