"use client";

import { createContext, useContext, type ReactNode } from "react";
import { adoptStudioClock, type StudioClock } from "@/lib/booking/studio-clock";

const ClockRevision = createContext<string | null>(null);
const StudioZone = createContext<string | null>(null);

export function StudioClockProvider({ clock, children }: { clock: StudioClock | null; children: ReactNode }) {
  if (clock) adoptStudioClock(clock);
  const revision = clock && JSON.stringify([clock.timeZone, clock.until, clock.offsets]);
  return (
    <StudioZone.Provider value={clock?.timeZone ?? null}>
      <ClockRevision.Provider value={revision}>{children}</ClockRevision.Provider>
    </StudioZone.Provider>
  );
}

export function useStudioZone(): string | null {
  return useContext(StudioZone);
}

export function useStudioClockUpdates() {
  useContext(ClockRevision);
}
