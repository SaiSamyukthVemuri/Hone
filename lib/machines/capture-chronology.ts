import type { RecordedReading } from "@/lib/machines/machine-queries";

export type ChronologyEntry = {
  captureId: string | null;
  groupKey: string;
  channels: number[];
  revision: number;
  recordedAt: string;
  deviceId: string;
  profileId: string;
  profileVersion: number;
  modeKey: string;
  readings: RecordedReading[];
};

function shownAtWithinSeries<T>(
  items: readonly T[],
  seriesOf: (item: T) => string,
  revisionOf: (item: T) => number,
  timeOf: (item: T) => string,
): Map<T, string> {
  const bySeries = new Map<string, T[]>();
  for (const item of items) {
    const k = seriesOf(item);
    const list = bySeries.get(k);
    if (list) list.push(item);
    else bySeries.set(k, [item]);
  }
  const shown = new Map<T, string>();
  for (const list of bySeries.values()) {
    const ordered = [...list].sort((a, b) => revisionOf(a) - revisionOf(b));
    let floor: string | null = null;
    for (const item of ordered) {
      const own = timeOf(item);
      const at: string = floor !== null && own < floor ? floor : own;
      shown.set(item, at);
      floor = at;
    }
  }
  return shown;
}

export function chronology(
  readings: readonly RecordedReading[],
): ChronologyEntry[] {
  const buckets = new Map<string, ChronologyEntry>();
  for (const r of readings) {
    const key =
      r.captureId ?? `legacy:${r.groupKey}:${r.revision}:${r.recordedAt}`;
    const existing = buckets.get(key);
    if (existing) {
      existing.readings.push(r);
      continue;
    }
    buckets.set(key, {
      captureId: r.captureId,
      groupKey: r.groupKey,
      channels: r.channels,
      revision: r.revision,
      recordedAt: r.recordedAt,
      deviceId: r.deviceId,
      profileId: r.profileId,
      profileVersion: r.profileVersion,
      modeKey: r.modeKey,
      readings: [r],
    });
  }

  const entries = [...buckets.values()];
  for (const e of entries) {
    e.readings.sort((a, b) => a.fieldKey.localeCompare(b.fieldKey));
  }

  const seriesOf = (e: ChronologyEntry) =>
    [e.deviceId, e.profileId, String(e.profileVersion), e.modeKey, e.groupKey].join(
      "::",
    );

  const shown = shownAtWithinSeries(
    entries,
    seriesOf,
    (e) => e.revision,
    (e) => e.recordedAt,
  );

  entries.sort((a, b) => {
    const ka = seriesOf(a);
    const kb = seriesOf(b);
    return (
      (shown.get(a) ?? a.recordedAt).localeCompare(shown.get(b) ?? b.recordedAt) ||
      ka.localeCompare(kb) ||
      a.revision - b.revision
    );
  });
  return entries;
}

export type SettingChange = {
  groupKey: string;
  fieldKey: string;
  stageKey: string | null;
  from: RecordedReading;
  to: RecordedReading;
};

const sameValue = (a: RecordedReading, b: RecordedReading): boolean => {
  if (a.value.kind !== b.value.kind) return false;
  if (a.value.kind === "absent" && b.value.kind === "absent") {
    return a.value.reason === b.value.reason;
  }
  if (a.value.kind === "text" && b.value.kind === "text") return a.value.value === b.value.value;
  if (a.value.kind === "value" && b.value.kind === "value") {
    return a.value.value === b.value.value;
  }
  return false;
};

export function changesWithin(
  entries: readonly ChronologyEntry[],
): SettingChange[] {
  const series = new Map<string, RecordedReading[]>();
  for (const e of entries) {
    for (const r of e.readings) {
      const key = [
        r.deviceId,
        r.groupKey,
        r.modeKey,
        r.profileId,
        r.profileVersion,
        r.stageKey ?? "",
        r.fieldKey,
      ].join("::");
      const list = series.get(key);
      if (list) list.push(r);
      else series.set(key, [r]);
    }
  }

  const out: SettingChange[] = [];
  for (const list of series.values()) {
    const ordered = [...list].sort((a, b) => a.revision - b.revision);
    for (let i = 1; i < ordered.length; i += 1) {
      const from = ordered[i - 1]!;
      const to = ordered[i]!;
      if (sameValue(from, to)) continue;
      out.push({
        groupKey: to.groupKey,
        fieldKey: to.fieldKey,
        stageKey: to.stageKey ?? null,
        from,
        to,
      });
    }
  }
  const changeSeries = (c: SettingChange) =>
    [
      c.to.deviceId,
      c.to.profileId,
      String(c.to.profileVersion),
      c.to.modeKey,
      c.to.groupKey,
      c.stageKey ?? "",
      c.fieldKey,
    ].join("::");
  const shownChange = shownAtWithinSeries(
    out,
    changeSeries,
    (c) => c.to.revision,
    (c) => c.to.recordedAt,
  );
  out.sort(
    (a, b) =>
      (shownChange.get(a) ?? a.to.recordedAt).localeCompare(
        shownChange.get(b) ?? b.to.recordedAt,
      ) ||
      a.to.revision - b.to.revision ||
      a.groupKey.localeCompare(b.groupKey) ||
      (a.stageKey ?? "").localeCompare(b.stageKey ?? "") ||
      a.fieldKey.localeCompare(b.fieldKey),
  );
  return out;
}
