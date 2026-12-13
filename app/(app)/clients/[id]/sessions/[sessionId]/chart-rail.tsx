"use client";

import { createContext, useContext, useMemo, useState, type ReactNode } from "react";

export type ChartRailRequest = { kind: "new" | "reuse"; blockId: string | null; n: number };

const ChartRail = createContext<{ request: ChartRailRequest | null; send: (kind: "new" | "reuse", blockId?: string | null) => void } | null>(null);

export function ChartRailProvider({ children }: { children?: ReactNode }) {
  const [request, setRequest] = useState<ChartRailRequest | null>(null);
  const value = useMemo(() => ({
    request,
    send: (kind: "new" | "reuse", blockId: string | null = null) =>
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
