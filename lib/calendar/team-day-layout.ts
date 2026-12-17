export const TEAM_DAY_RAIL_PX = 60;
export const TEAM_DAY_COLUMN_MIN_WIDTH_REM = 12;

export function teamDayGridTemplate(columnCount: number): string {
  const n = Number.isFinite(columnCount) ? Math.max(1, Math.floor(columnCount)) : 1;
  return `${TEAM_DAY_RAIL_PX}px repeat(${n}, minmax(${TEAM_DAY_COLUMN_MIN_WIDTH_REM}rem, 1fr))`;
}
