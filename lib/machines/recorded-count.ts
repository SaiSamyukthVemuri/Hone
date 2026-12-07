import type { RecordedReading } from "@/lib/machines/machine-queries";

export function currentSettingCount(readings: readonly RecordedReading[]): number {
  const top = new Map<string, number>();
  for (const r of readings) top.set(r.groupKey, Math.max(top.get(r.groupKey) ?? 0, r.revision));
  const seen = new Set<string>();
  for (const r of readings) {
    if (r.revision !== top.get(r.groupKey)) continue;
    if (r.value.kind === "absent") continue;
    seen.add(`${r.groupKey}\u0000${r.fieldKey}`);
  }
  return seen.size;
}

export function recordedSummary(readings: readonly RecordedReading[]): {
  current: number;
  earlierVersions: boolean;
  absenceOnly: boolean;
} {
  const top = new Map<string, number>();
  for (const r of readings) top.set(r.groupKey, Math.max(top.get(r.groupKey) ?? 0, r.revision));
  const current = currentSettingCount(readings);
  return {
    current,
    earlierVersions: readings.some((r) => r.revision < (top.get(r.groupKey) ?? 0)),
    absenceOnly: readings.length > 0 && current === 0,
  };
}
