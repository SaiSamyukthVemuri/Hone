import { activeModes, type MachineProfile } from "./profile-contract";
import { offerPublishedModesOnly } from "./published-offer";

export function modesRequiredToRegister(profile: MachineProfile, published: readonly string[]): string[] {
  const [offered] = offerPublishedModesOnly([profile], new Map([[profile.profileId, published]]));
  return activeModes(offered!).map((m) => m.key);
}

export function listableProfiles(
  active: readonly MachineProfile[],
  publishedModes: (profile: MachineProfile) => readonly string[] | null,
): MachineProfile[] {
  return active.filter((p) => {
    const published = publishedModes(p);
    if (!published) return false;
    const wanted = modesRequiredToRegister(p, published);
    return wanted.length > 0 && wanted.every((k) => published.includes(k));
  });
}
