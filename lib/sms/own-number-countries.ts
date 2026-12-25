// Constraint: a Canadian local number needs a carrier registration no application can file yet, so it stays closed.
export const OWN_NUMBER_WAYS = {
  toll_free: { open: true, registration: "toll_free_verification", countries: ["US"] },
  ca_local: { open: false, registration: "canada_10dlc", countries: ["CA"] },
} as const;

// Constraint: only a US studio gets its own number; a Canadian one shares Hone's Canadian number (owner, 25 Dec).
export function ownNumberPath(country: string | null): "toll_free" | null {
  const { open, countries } = OWN_NUMBER_WAYS.toll_free;
  return open && countries.some((c) => c === country) ? "toll_free" : null;
}
