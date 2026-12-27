import { PROFILE_PANEL } from "@/components/profile-panel";
import { IntelligenceBriefing } from "@/components/intelligence-briefing";
import { profileComparisons } from "@/lib/treatment-review/intelligence-profile";

type Inputs = Parameters<typeof profileComparisons>;

export function IntelligenceComparison({ studioId, clientId, sessions, blocks, now, zone }: {
  studioId: string;
  clientId: string;
  sessions: Inputs[2];
  blocks: Inputs[3];
  now: number;
  zone: string;
}) {
  const rows = profileComparisons(studioId, clientId, sessions, blocks, now);
  if (!rows?.length) return null;
  return (
    <div className={PROFILE_PANEL}>
      <IntelligenceBriefing rows={rows} zone={zone} />
    </div>
  );
}
