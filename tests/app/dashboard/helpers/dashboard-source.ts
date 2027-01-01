import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (name: string) => readFileSync(join(process.cwd(), "app/(app)/dashboard", name), "utf8");

/** One visit of the day: everything a row can show. */
export const ROW_SRC = read("appointment-row.tsx");

/** The dashboard page together with the row it draws for each visit, in the order they are shown. */
export const DASHBOARD_WITH_ROWS = [read("page.tsx"), ROW_SRC].join("\n");
