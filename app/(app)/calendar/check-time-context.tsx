"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";

export type PickedTime = { date: string; localTime: string; practitionerId?: string | null };

type CheckTimeGrid = { picking: boolean; pick: (time: PickedTime) => void; addGrid: () => () => void };

export const CheckTimeContext = createContext<CheckTimeGrid | null>(null);

export function useCalendarTimePick(): ((time: PickedTime) => void) | null {
  const context = useContext(CheckTimeContext);
  const addGrid = context?.addGrid;
  useEffect(() => addGrid?.(), [addGrid]);
  return context?.picking ? context.pick : null;
}

export function useCheckTime(onPicked: () => void) {
  const [take, setTake] = useState<((time: PickedTime) => void) | null>(null);
  const picking = take !== null;
  const [grids, setGrids] = useState(0);
  const addGrid = useCallback(() => {
    setGrids((n) => n + 1);
    return () => setGrids((n) => n - 1);
  }, []);
  useEffect(() => {
    if (!picking) return;
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && setTake(null);
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [picking]);
  const grid = useMemo<CheckTimeGrid>(() => ({
    picking,
    addGrid,
    pick: (time) => {
      setTake(null);
      onPicked();
      take?.(time);
    },
  }), [picking, take, addGrid, onPicked]);
  const startPicking = useCallback((onPick: (time: PickedTime) => void) => setTake(() => onPick), []);
  const stopPicking = useCallback(() => setTake(null), []);
  return { grid, picking, canPick: grids > 0, startPicking, stopPicking };
}
