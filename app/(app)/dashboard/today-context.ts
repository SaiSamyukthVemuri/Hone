"use client";

import { createContext, useContext, type RefObject } from "react";
import type { TodayRow, TodayView } from "@/lib/dashboard/today-list";

export type TodayListState = {
  view: TodayView;
  chooseView: (view: TodayView) => void;
  row: (id: string) => TodayRow | undefined;
  isOpen: (id: string) => boolean;
  setRowOpen: (id: string, open: boolean) => void;
  listed: readonly string[];
  finished: { ids: readonly string[]; label: string; shown: boolean; toggle: () => void };
  now: { exists: boolean; inView: boolean; jump: () => void };
  list: RefObject<HTMLDivElement | null>;
  heading: RefObject<HTMLDivElement | null>;
  openedByServer: boolean;
  openingScript: string;
};

export const TodayListContext = createContext<TodayListState | null>(null);

export function useTodayList(): TodayListState {
  const state = useContext(TodayListContext);
  if (!state) throw new Error("useTodayList needs a TodayList around it");
  return state;
}

export type TodayRowState = {
  open: boolean;
  isCurrent: boolean;
  isNext: boolean;
  started: boolean;
  detailsId: string;
  setOpen: (open: boolean) => void;
};

export const TodayRowContext = createContext<TodayRowState>({
  open: true,
  isCurrent: false,
  isNext: false,
  started: true,
  detailsId: "",
  setOpen: () => undefined,
});

export function useTodayRow(): TodayRowState {
  return useContext(TodayRowContext);
}
