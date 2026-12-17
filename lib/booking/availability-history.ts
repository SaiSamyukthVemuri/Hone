export function pushAvailabilityHistory(
  history: string[],
  leavingDate: string,
): string[] {
  return [...history, leavingDate];
}

export function popAvailabilityHistory(history: string[]): {
  previous: string | null;
  rest: string[];
} {
  if (history.length === 0) return { previous: null, rest: history };
  return {
    previous: history[history.length - 1],
    rest: history.slice(0, -1),
  };
}
