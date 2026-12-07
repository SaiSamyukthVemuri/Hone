import { activeModes, type MachineProfile } from "./profile-contract";

export function listableProfiles(
  active: readonly MachineProfile[],
  publishedModes: (profile: MachineProfile) => readonly string[] | null,
): MachineProfile[] {
  return active.filter((p) => {
    const published = publishedModes(p);
    if (!published) return false;
    const wanted = activeModes(p).map((m) => m.key);
    return wanted.length > 0 && wanted.every((k) => published.includes(k));
  });
}
