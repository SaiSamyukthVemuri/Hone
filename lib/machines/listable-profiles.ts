import { activeModes, type MachineProfile } from "./profile-contract";
import { offerPublishedModesOnly } from "./published-offer";

/**
 * The modes registering `profile` needs published, given the modes that are. Every active mode, except that a 3G first-slice mode not yet
 * published is WITHHELD rather than required (lib/machines/published-offer.ts): the code naming a new mode is live before its contract, so
 * requiring it would hide a machine whose other modes chart today. An empty answer means nothing of the profile can be charted yet.
 */
export function modesRequiredToRegister(profile: MachineProfile, published: readonly string[]): string[] {
  const [offered] = offerPublishedModesOnly([profile], new Map([[profile.profileId, published]]));
  return activeModes(offered!).map((m) => m.key);
}

/**
 * An owner is shown a model only if registering it can succeed: every mode `modesRequiredToRegister` names must have a published contract
 * at the profile's current version, and there must be at least one. `registerMachineAction` enforces the same rule; this keeps the settings
 * list from offering a model that then refuses ("never expose an unfinished control"). `publishedModes` is null when the read failed, which
 * lists nothing (fail closed).
 */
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
