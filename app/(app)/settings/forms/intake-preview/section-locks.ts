export const STANDARD_SECTION_LOCKS: Readonly<Record<number, string>> = Object.freeze({
  1: "Keeps the client profile and emergency contact current.",
  2: "Used to plan treatment and spot concerns.",
  3: "Screens conditions, medicines and allergies for safety.",
  4: "Screens skin and scarring risk, and sets the Fitzpatrick type.",
  5: "Only the client can confirm these.",
});

export function standardSectionLock(stepId: number): string | undefined {
  return Object.hasOwn(STANDARD_SECTION_LOCKS, stepId) ? STANDARD_SECTION_LOCKS[stepId] : undefined;
}
