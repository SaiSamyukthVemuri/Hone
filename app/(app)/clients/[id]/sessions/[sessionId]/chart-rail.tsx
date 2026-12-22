"use client";

import { createContext, useContext, useMemo, useState, type ReactNode } from "react";

export type ChartRailKind = "new" | "reuse" | "reselect";

export type ChartRailRequest = { kind: ChartRailKind; blockId: string | null; n: number };

const ChartRail = createContext<{ request: ChartRailRequest | null; send: (kind: ChartRailKind, blockId?: string | null) => void } | null>(null);

export function ChartRailProvider({ children }: { children?: ReactNode }) {
  const [request, setRequest] = useState<ChartRailRequest | null>(null);
  const value = useMemo(() => ({
    request,
    send: (kind: ChartRailKind, blockId: string | null = null) =>
      setRequest((r) => ({ kind, blockId, n: (r?.n ?? 0) + 1 })),
  }), [request]);
  return <ChartRail.Provider value={value}>{children}</ChartRail.Provider>;
}

export function useChartRailRequest(): ChartRailRequest | null {
  return useContext(ChartRail)?.request ?? null;
}

export function useChartRailSend() {
  return useContext(ChartRail)?.send ?? null;
}
