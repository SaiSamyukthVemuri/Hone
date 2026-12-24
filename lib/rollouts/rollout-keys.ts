export const ADMIN_ROLLOUTS = [
  {
    key: "charting_new_view_xcell",
    title: "xCell MultiPlex rollout",
    description: "Off hides the xCell offer. Pilot shows it to the studios listed below. All shows it to every studio. This setting neither creates machines nor writes chart records. Existing saved MultiPlex blocks stay readable in every mode.",
    modes: ["off", "pilot", "all"],
  },
  {
    key: "machine_switches",
    title: "Machines page rollout",
    description: "Off: nobody sees the new Settings > Machines page. Pilot: only the studios listed below. There is no All for this rollout. This changes what the app offers; it never creates a machine, block or reading in any studio.",
    modes: ["off", "pilot"],
  },
  {
    key: "studio_taxes",
    title: "Studio tax settings",
    description: "All makes tax settings available to owners. Each owner must enable collection. Off stops tax collection across studios without changing past sales or owner settings.",
    modes: ["off", "all"],
  },
  {
    key: "commissions",
    title: "Commission tracking",
    description: "Off: no studio sees commissions. Pilot: only the studios listed below. All: every studio on the Studio plan. The owner still has to turn it on in Settings > Team > Commissions. This changes what the app offers; it never pays anyone and never changes a payment, and saved statements are kept in every mode.",
    modes: ["off", "pilot", "all"],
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
