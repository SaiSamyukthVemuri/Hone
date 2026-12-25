import "server-only";

import { inferStripeLivemode } from "@/lib/stripe/server";

// Constraint: made-up insurer answers exist only where the switch is set and Stripe is in test mode.
export const simulatorOn = () => process.env.HONE_INSURANCE_SIMULATOR === "1" && !inferStripeLivemode();
