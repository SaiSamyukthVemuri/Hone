export type CalLayoutConstants = { minColumnPx: number; singleColumnMaxPx: number | null; railPx: number; source: string };

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

export async function loadCalLayoutConstants(): Promise<CalLayoutConstants> {
  const own = path.resolve(process.cwd(), "lib/calendar/team-day-layout.ts");
  const src = process.env.CAL_CONSTANTS_SOURCE ?? (existsSync(own) ? own : undefined);
  if (src) {
    const text = readFileSync(src, "utf8");
    const num = (name: string): number => {
      const m = new RegExp(`export const ${name}\\s*=\\s*([0-9.]+)\\s*;`).exec(text);
      if (!m) throw new Error(`${src} does not declare the named constant ${name}`);
      return Number(m[1]);
    };
    const rail = num("TEAM_DAY_RAIL_PX");
    const columnPx = num("TEAM_DAY_COLUMN_WIDTH_REM") * 16;
    return { minColumnPx: columnPx - 1, singleColumnMaxPx: columnPx + 1, railPx: rail, source: `${src} (TEAM_DAY_RAIL_PX=${rail}, TEAM_DAY_COLUMN_WIDTH_REM=${columnPx / 16})` };
  }
  return { minColumnPx: 144, singleColumnMaxPx: null, railPx: 60, source: "production literals (9rem minimum, no named constant)" };
}
