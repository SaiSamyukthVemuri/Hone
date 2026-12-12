export const ADMIN_ROLLOUTS = [
  {
    key: "charting_new_view_xcell",
    title: "xCell MultiPlex and New view rollout",
    description: "Off: nobody sees it. Pilot: only the studios listed below. All: every studio. This changes what the app offers; it never creates a machine, block or reading in any studio. Existing saved MultiPlex blocks stay readable in every mode.",
    modes: ["off", "pilot", "all"],
  },
  {
    key: "machine_switches",
    title: "Machines page rollout",
    description: "Off: nobody sees the new Settings > Machines page. Pilot: only the studios listed below. There is no All for this rollout. This changes what the app offers; it never creates a machine, block or reading in any studio.",
    modes: ["off", "pilot"],
  },
] as const;

export type AdminRollout = (typeof ADMIN_ROLLOUTS)[number];
export type RolloutKey = AdminRollout["key"];

export function parseRolloutKey(value: unknown): RolloutKey | null {
  return ADMIN_ROLLOUTS.find((r) => r.key === value)?.key ?? null;
}

export function adminRollout(key: RolloutKey): AdminRollout {
  return ADMIN_ROLLOUTS.find((r) => r.key === key)!;
}
