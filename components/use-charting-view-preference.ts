"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import {
  NOT_REMEMBERED_MESSAGE,
  strictChartingView,
  type ChartingView,
} from "@/lib/charting/view-preference";

type Save = (view: ChartingView) => Promise<{ ok: boolean }>;

export function useChartingViewPreference(initial: ChartingView, save: Save) {
  const [view, setViewState] = useState<ChartingView>(initial);
  const [notice, setNotice] = useState<string | null>(null);
  const latest = useRef(0);
  const setView = useCallback(
    (next: ChartingView) => {
      if (strictChartingView(next) === null) return;
      setViewState(next);
      const ticket = ++latest.current;
      void (async () => {
        let ok = false;
        try {
          ok = (await save(next)).ok === true;
        } catch {
          ok = false;
        }
        if (ticket !== latest.current) return;
        setNotice(ok ? null : NOT_REMEMBERED_MESSAGE);
      })();
    },
    [save],
  );
  return useMemo(() => ({ view, setView, notice }), [view, setView, notice]);
}
