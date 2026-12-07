export const HOUR_START = 6;
export const HOUR_END = 23;
export const ROW_HEIGHT_PX = 30;
export const ROW_MINUTES = 30;
export const VISIBLE_MINUTES = (HOUR_END - HOUR_START) * 60;
export const GRID_HEIGHT = (VISIBLE_MINUTES / ROW_MINUTES) * ROW_HEIGHT_PX;
