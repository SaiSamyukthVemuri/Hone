import { XCELL_PUR_PROFILE_ID } from "./xcell-pur";

/**
 * What NEW charting entry offers, kept apart from what the contract DECLARES (HON-8, Chloe 27 Nov).
 *
 * The contract is history. A visit that recorded a UL keeps showing it with the contract's label and unit, so `displayed_ul` stays declared in
 * the xCell Pur profile and nothing here edits it (an edit would be a new contract version, and every registered unit would go stale).
 * What changed is only that new entry stops offering the field and stops writing it, and that two readings no longer carry their long note.
 *
 * Both rules are keyed by profile, mode and field so another machine's EL or UL is never touched.
 */
const ID = (profileId: string, modeKey: string, fieldKey: string) => `${profileId}::${modeKey}::${fieldKey}`;

/** Fields new entry no longer offers or accepts. History keeps them. */
const RETIRED_FROM_NEW_ENTRY: ReadonlySet<string> = new Set([ID(XCELL_PUR_PROFILE_ID, "multiplex", "displayed_ul")]);

/**
 * Fields whose contract note is evidence for the record, not help for the practitioner, so the entry form does not print it.
 * The two Apilus 3G notes cite manual pages (Sam, 5 Dec: no manual citations on the chart). The published contracts keep them unchanged;
 * tests/lib/machines/chart-no-citations.test.ts checks every active Senior and Junior 3G field, so a new citing note is caught there.
 */
const QUIET_ON_ENTRY: ReadonlySet<string> = new Set([
  ID(XCELL_PUR_PROFILE_ID, "multiplex", "displayed_el"),
  ID("dectro-apilus:senior-3g", "omniblend", "max_hf"),
  ID("dectro-apilus:junior-3g", "electrolysis", "galvanic_current"),
]);

export function isRetiredFromNewEntry(profileId: string, modeKey: string, fieldKey: string): boolean {
  return RETIRED_FROM_NEW_ENTRY.has(ID(profileId, modeKey, fieldKey));
}

export function isQuietOnEntry(profileId: string, modeKey: string, fieldKey: string): boolean {
  return QUIET_ON_ENTRY.has(ID(profileId, modeKey, fieldKey));
}
