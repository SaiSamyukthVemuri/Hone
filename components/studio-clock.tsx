"use client";

import { createContext, useContext, type ReactNode } from "react";
import { adoptStudioClock, type StudioClock } from "@/lib/booking/studio-clock";

const Clock = createContext<StudioClock | null>(null);
const StudioZone = createContext<string | null>(null);

export function StudioClockProvider({ clock, children }: { clock: StudioClock | null; children: ReactNode }) {
  if (clock) adoptStudioClock(clock);
  return (
    <StudioZone.Provider value={clock?.timeZone ?? null}>
      <Clock.Provider value={clock}>{children}</Clock.Provider>
    </StudioZone.Provider>
  );
}

export function useStudioZone(): string | null {
  return useContext(StudioZone);
}

export function useStudioClockUpdates() {
  useContext(Clock);
}
