import { XCELL_PUR_PROFILE_ID } from "./xcell-pur";

const ID = (profileId: string, modeKey: string, fieldKey: string) => `${profileId}::${modeKey}::${fieldKey}`;

const RETIRED_FROM_NEW_ENTRY: ReadonlySet<string> = new Set([ID(XCELL_PUR_PROFILE_ID, "multiplex", "displayed_ul")]);

const QUIET_ON_ENTRY: ReadonlySet<string> = new Set([
  ID(XCELL_PUR_PROFILE_ID, "multiplex", "displayed_el"),
  ID("dectro-apilus:senior-3g", "omniblend", "max_hf"),
  ID("dectro-apilus:junior-3g", "electrolysis", "galvanic_current"),
]);

const WITHOUT_FIELD_NOTES: ReadonlySet<string> = new Set([`${XCELL_PUR_PROFILE_ID}::multiplex`]);

export function hidesFieldNotes(profileId: string, modeKey: string): boolean {
  return WITHOUT_FIELD_NOTES.has(`${profileId}::${modeKey}`);
}

export function isRetiredFromNewEntry(profileId: string, modeKey: string, fieldKey: string): boolean {
  return RETIRED_FROM_NEW_ENTRY.has(ID(profileId, modeKey, fieldKey));
}

export function isQuietOnEntry(profileId: string, modeKey: string, fieldKey: string): boolean {
  return QUIET_ON_ENTRY.has(ID(profileId, modeKey, fieldKey));
}
