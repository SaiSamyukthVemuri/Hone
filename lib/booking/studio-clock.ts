export type StudioClock = {
  timeZone: string;
  until: number;
  offsets: [from: number, minutes: number][];
};

const SERVED = new Map<string, StudioClock>();

// Constraint: only a browser takes the server's clock; the server must keep reading its own time zone rules.
export function adoptStudioClock(clock: StudioClock): void {
  if (typeof window !== "undefined") SERVED.set(clock.timeZone, clock);
}

export function servedStudioClock(timeZone: string): Readonly<StudioClock> | undefined {
  return SERVED.get(timeZone);
}

export function servedOffsetMinutes(at: Date, timeZone: string): number | null {
  const clock = servedStudioClock(timeZone);
  const ms = at.getTime();
  if (!clock || !(ms < clock.until)) return null;
  for (let i = clock.offsets.length - 1; i >= 0; i -= 1) {
    const [from, minutes] = clock.offsets[i];
    if (from <= ms) return minutes;
  }
  return null;
}
