import type { ProfileTab } from "@/components/profile-tab";

const ENABLED = process.env.NODE_ENV !== "production";

export class DeferredReadError extends Error {
  constructor(tab: string, reads: readonly string[]) {
    super(
      `Client Profile "${tab}" renders data whose read was deferred: ` +
        `${reads.join(", ")}. The tab would show an empty state over data ` +
        `that may exist. Widen the gate, or stop rendering it on this tab.`,
    );
    this.name = "DeferredReadError";
  }
}

export function requireLoadedForTab(
  activeTab: ProfileTab,
  contract: Partial<Record<ProfileTab, Record<string, boolean>>>,
): void {
  if (!ENABLED) return;
  const required = contract[activeTab];
  if (!required) return;
  const deferred = Object.keys(required).filter((name) => !required[name]);
  if (deferred.length > 0) throw new DeferredReadError(activeTab, deferred);
}
