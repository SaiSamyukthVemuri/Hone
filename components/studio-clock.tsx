"use client";

import { createContext, useContext, type ReactNode } from "react";
import { adoptStudioClock, type StudioClock } from "@/lib/booking/studio-clock";

const StudioZone = createContext<string | null>(null);

export function StudioClockProvider({ clock, children }: { clock: StudioClock | null; children: ReactNode }) {
  if (clock) adoptStudioClock(clock);
  return <StudioZone.Provider value={clock?.timeZone ?? null}>{children}</StudioZone.Provider>;
}

export function useStudioZone(): string | null {
  return useContext(StudioZone);
}
