import type { MachineProfile } from "./profile-contract";
import { FIRST_SLICE_ACTIVE_MODES } from "./apilus-3g";
import { XCELL_PRO_PROFILE_ID } from "./studio-machine-settings";

export const PUBLICATION_GATED_PROFILES: readonly string[] = Object.freeze([...Object.keys(FIRST_SLICE_ACTIVE_MODES), XCELL_PRO_PROFILE_ID]);

export function isPublicationGated(profile: MachineProfile): boolean {
  return profile.availability === "active" && PUBLICATION_GATED_PROFILES.includes(profile.profileId);
}

export function gatedProfilesFor(catalogue: readonly MachineProfile[], profileIds: Iterable<string>): MachineProfile[] {
  const wanted = new Set(profileIds);
  return catalogue.filter((p) => isPublicationGated(p) && wanted.has(p.profileId));
}

export function offerPublishedModesOnly(
  catalogue: readonly MachineProfile[],
  published: ReadonlyMap<string, readonly string[] | null>,
): MachineProfile[] {
  return catalogue.map((p) => {
    if (!isPublicationGated(p)) return p;
    const keys = published.get(p.profileId) ?? null;
    if (p.modes.every((m) => m.availability !== "active" || (keys !== null && keys.includes(m.key)))) return p;
    return {
      ...p,
      modes: p.modes.map((m) =>
        m.availability === "active" && (keys === null || !keys.includes(m.key)) ? { ...m, availability: "blocked" as const } : m,
      ),
    };
  });
}
