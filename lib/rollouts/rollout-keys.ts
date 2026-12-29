// Constraint: Machines, xCell and tax settings are for every studio since 0575, so they have no switch.
export const ADMIN_ROLLOUTS = [
  {
    key: "front_desk",
    title: "Front Desk",
    description: "Pilot: owners of the studios listed below can invite receptionists, up to the number in their plan, and those receptionists can work at the front desk. It grants no seat and invites nobody. Off closes Front Desk in every studio at once: nobody can be invited, and receptionists who already have a seat lose access until it is on again. Their seats and the studio's records stay.",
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
