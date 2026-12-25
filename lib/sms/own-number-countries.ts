// Constraint: a Canadian local number needs a carrier registration no application can file yet, so it stays closed.
export const OWN_NUMBER_WAYS = {
  toll_free: { open: true, registration: "toll_free_verification", countries: ["US", "CA"] },
  ca_local: { open: false, registration: "canada_10dlc", countries: ["CA"] },
} as const;

// Constraint: a new studio's own number is a toll-free number that Hone picks, in both countries.
export function ownNumberPath(country: string | null): "toll_free" | null {
  const { open, countries } = OWN_NUMBER_WAYS.toll_free;
  return open && countries.some((c) => c === country) ? "toll_free" : null;
}
