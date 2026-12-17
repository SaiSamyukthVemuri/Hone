export const API_MAX_ROWS = 1000;

export function mayBeTruncated(rowCount: number): boolean {
  return rowCount >= API_MAX_ROWS;
}
