
export const HOUR_START = 6;
export const HOUR_END = 23;
export const ROW_HEIGHT_PX = 30;
export const ROW_MINUTES = 30;
export const VISIBLE_MINUTES = (HOUR_END - HOUR_START) * 60;
export const GRID_HEIGHT = (VISIBLE_MINUTES / ROW_MINUTES) * ROW_HEIGHT_PX;

export function formatHourLabel(hour24: number): string {
  const period = hour24 >= 12 ? "PM" : "AM";
  const h12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
  return `${h12} ${period}`;
}

export function gridPlacement(minutesFromGridTop: number, durationMinutes: number): { top: number; height: number } | null {
  if (minutesFromGridTop < 0 || minutesFromGridTop >= VISIBLE_MINUTES) return null;
  return {
    top: (minutesFromGridTop / ROW_MINUTES) * ROW_HEIGHT_PX,
    height: Math.max(ROW_HEIGHT_PX - 2, (durationMinutes / ROW_MINUTES) * ROW_HEIGHT_PX - 2),
  };
}

export function laneLeft(lane: { column: number; columns: number }): string {
  return `calc(${100 * lane.column / lane.columns}% + 4px)`;
}
export function laneRight(lane: { column: number; columns: number }): string {
  return `calc(${100 * (lane.columns - lane.column - 1) / lane.columns}% + 4px)`;
}
