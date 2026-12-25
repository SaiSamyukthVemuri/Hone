import "server-only";

import { parseStripeSecretKey } from "@/lib/stripe/key-shape";

// Constraint: made-up answers need the switch and a readable Stripe test key.
export const simulatorOn = () => process.env.HONE_INSURANCE_SIMULATOR === "1" && parseStripeSecretKey(process.env.STRIPE_SECRET_KEY ?? "")?.mode === "test";
