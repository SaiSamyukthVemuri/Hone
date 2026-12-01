/**
 * WHAT THE MODALITY CHOICE OFFERS (HON-8, Chloe, iPad).
 *
 * MultiPlex is a NATIVE machine (the xCell Pur contract), and it can only be bound to a NEW area: an existing area is never switched to it
 * (block-setup-form.tsx, `multiplexOffered`). On a saved area the Modality list used to show "MultiPlex" anyway, and choosing it wrote only the plain
 * label, so the structured readings never appeared. Offering a choice that cannot do what it says is the defect; the choice is not offered there.
 *
 * Kept on purpose: an area that ALREADY carries the MultiPlex label still shows it (a recorded value is never hidden), and a NEW area's list is
 * untouched, including when the route is missing (a different case, not changed here). Nothing here reads, edits or clears a reading.
 */
export const MULTIPLEX_MODALITY_VALUE = "Multiplex";
export const MULTIPLEX_NEEDS_NEW_AREA = "To chart MultiPlex, add a new area with + Add settings block. The readings here are kept.";

export function modalityChoices(input: {
  options: readonly string[];
  multiplexOffered: boolean;
  multiplexSelected: boolean;
  /** The area being edited already exists (it has a saved block). */
  existingArea: boolean;
  /** The stored modality label, or "". */
  current: string;
}): readonly string[] {
  if (!input.existingArea || input.multiplexOffered || input.multiplexSelected || input.current === MULTIPLEX_MODALITY_VALUE) return input.options;
  return input.options.filter((o) => o !== MULTIPLEX_MODALITY_VALUE);
}

/** True when the list above hid MultiPlex because the area is saved, so the area can say why. */
export function multiplexHiddenOnSavedArea(input: { options: readonly string[]; shown: readonly string[] }): boolean {
  return input.options.includes(MULTIPLEX_MODALITY_VALUE) && !input.shown.includes(MULTIPLEX_MODALITY_VALUE);
}
