import type { SetupPath } from "./setup-consent";

// Constraint: own-number setup is US toll-free only; Hone can read no approval for a Canadian local one.
export function ownNumberPath(country: string | null): Extract<SetupPath, "toll_free"> | null {
  return country === "US" ? "toll_free" : null;
}
