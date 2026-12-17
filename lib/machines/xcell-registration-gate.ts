import { chartingRolloutFor, readChartingRollout, type RolloutRead } from "@/lib/rollouts/charting-rollout";

export async function xcellRegistrationAllowed(studioId: string | null | undefined): Promise<boolean> {
  return chartingRolloutFor(studioId);
}

export async function xcellRegistrationState(studioId: string | null | undefined): Promise<RolloutRead> {
  return readChartingRollout(studioId);
}
