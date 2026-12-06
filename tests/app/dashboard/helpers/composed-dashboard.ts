import { readFileSync } from "node:fs";
import { join } from "node:path";

const PAGE_PATH = "app/(app)/dashboard/page.tsx";
const STACK_PATH = "app/(app)/dashboard/secondary-stack.tsx";

const BOUNDARY_OPEN_RE =
  /<Suspense\b(?:(?!<Suspense)[\s\S])*?fallback=\{<SecondaryStackSkeleton \/>\}[\s\S]*?>/;
const BOUNDARY_CLOSE = "</Suspense>";

function read(rel: string): string {
  return readFileSync(join(process.cwd(), rel), "utf8");
}

export const DASHBOARD_PAGE_SRC = read(PAGE_PATH);
export const SECONDARY_STACK_SRC = read(STACK_PATH);

export function composedDashboardSource(): string {
  const src = DASHBOARD_PAGE_SRC;
  const match = BOUNDARY_OPEN_RE.exec(src);
  const open = match ? match.index : -1;
  if (!match) {
    throw new Error(
      `composed-dashboard: boundary not found in ${PAGE_PATH}. ` +
        `If the Suspense boundary was renamed or removed, update this helper ` +
        `deliberately — do not let the hierarchy guards fall back to reading ` +
        `half the page.`,
    );
  }
  const close = src.indexOf(BOUNDARY_CLOSE, open + match[0].length);
  if (close < 0) {
    throw new Error("composed-dashboard: unterminated Suspense boundary");
  }
  return (
    src.slice(0, open) +
    SECONDARY_STACK_SRC +
    src.slice(close + BOUNDARY_CLOSE.length)
  );
}

export const COMPOSED_DASHBOARD = composedDashboardSource();
