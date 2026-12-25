import "server-only";

import { parseStripeSecretKey } from "@/lib/stripe/key-shape";
import { secretKeyFor } from "@/lib/stripe/platform-routing";

// Constraint: made-up answers need the switch and a readable Stripe test key.
export const simulatorOn = () => process.env.HONE_INSURANCE_SIMULATOR === "1" && parseStripeSecretKey(secretKeyFor("CA", process.env) ?? "")?.mode === "test";
