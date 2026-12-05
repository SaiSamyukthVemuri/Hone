import type { MachineProfile } from "./profile-contract";
import { FIRST_SLICE_ACTIVE_MODES } from "./apilus-3g";

/**
 * THE PUBLICATION GATE (HON-81; Sam, 5 Dec: "the new modes appear only once they can save").
 *
 * A 3G first-slice mode is offered only once its field contract is PUBLISHED for that exact profile version. The catalogue alone is
 * not enough: production publication can run only from a commit already on production (scripts/lib/hosted-publish.mjs refuses any
 * other HEAD), so the code that names a new mode is always live BEFORE its contract. Without this gate the picker would offer, for
 * example, Junior Thermolysis to a studio with a live Junior unit while every save of it was refused for want of a contract.
 *
 * FAILS CLOSED, and only for these profiles. A gated profile whose read failed (null) or is missing offers none of its gated modes.
 * Every other profile (xCell Pur, the synthetic demo profile, any later machine) is returned as the same object whatever the reads did,
 * so a read error can never hide one of its modes. Saved charts are unaffected: they render against the full catalogue and the
 * contract they were recorded under (components/machines/machine-recorded-setups.tsx).
 */
export const PUBLICATION_GATED_PROFILES: readonly string[] = Object.freeze(Object.keys(FIRST_SLICE_ACTIVE_MODES));

export function isPublicationGated(profile: MachineProfile): boolean {
  return profile.availability === "active" && PUBLICATION_GATED_PROFILES.includes(profile.profileId);
}

/** The gated, active catalogue profiles among `profileIds`: the only ones whose published modes need reading. */
export function gatedProfilesFor(catalogue: readonly MachineProfile[], profileIds: Iterable<string>): MachineProfile[] {
  const wanted = new Set(profileIds);
  return catalogue.filter((p) => isPublicationGated(p) && wanted.has(p.profileId));
}

/**
 * `published` maps a gated profile id to the mode keys published for the catalogue's (active) version of it, or to null when that read
 * failed. A gated mode that is active in the catalogue but not published is returned `blocked`; nothing else changes.
 */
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
