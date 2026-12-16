export const STANDARD_SECTION_LOCKS: Readonly<Record<number, string>> = Object.freeze({
  1: "These answers keep the client profile and emergency contact up to date.",
  2: "Your electrologist uses these answers to plan treatment and spot concerns.",
  3: "Screens for conditions, medicines and allergies that affect whether treatment is safe.",
  4: "Screens skin, sun and scarring risk. All ten skin questions are needed for the Fitzpatrick type.",
  5: "The client confirms these personally. Only the client can tick them.",
});

export function standardSectionLock(stepId: number): string | undefined {
  return Object.hasOwn(STANDARD_SECTION_LOCKS, stepId) ? STANDARD_SECTION_LOCKS[stepId] : undefined;
}
