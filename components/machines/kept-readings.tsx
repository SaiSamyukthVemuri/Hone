"use client";

import { createContext, useContext, useEffect, type MutableRefObject } from "react";
import {
  groupsHaveEntries,
  keepReadings,
  type KeptReadings,
  type KeptReadingsFit,
  type ReadingsTarget,
} from "@/lib/machines/kept-readings";
import type { SettingGroupDraft } from "@/lib/machines/setting-groups";

export type OpenReadings = { readings: KeptReadings; edited: boolean };

export type KeptReadingsApi = {
  offer: KeptReadings | null;
  onFit: (fit: KeptReadingsFit) => void;
  onOpenReadings: (open: OpenReadings | null) => void;
  putBack: MutableRefObject<((readings: KeptReadings) => boolean) | null>;
};

export const KeptReadingsContext = createContext<KeptReadingsApi | null>(null);

export const useKeptReadings = () => useContext(KeptReadingsContext);

export function useReportOpenReadings({ target, groups, groupOrdinal, edited }: {
  target: ReadingsTarget | null;
  groups: SettingGroupDraft[];
  groupOrdinal: number;
  edited: boolean;
}): void {
  const report = useKeptReadings()?.onOpenReadings;
  const open = report && target && groupsHaveEntries(groups) ? JSON.stringify({ readings: keepReadings(target, groups, groupOrdinal), edited }) : null;
  useEffect(() => {
    report?.(open === null ? null : (JSON.parse(open) as OpenReadings));
  }, [report, open]);
  useEffect(() => () => report?.(null), [report]);
}
