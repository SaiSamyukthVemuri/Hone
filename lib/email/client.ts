import { Resend } from "resend";
import {
  assertFakeResendNotRequestedInDeployment,
  createFakeResendTransport,
  isE2eFakeResendEnabled,
  type MinimalEmailTransport,
} from "./e2e-fake-resend";

assertFakeResendNotRequestedInDeployment();

const apiKey = process.env.KAPPA_OWNER_ACCEPTANCE === "true" ? undefined : process.env.RESEND_API_KEY;
if (!apiKey && !isE2eFakeResendEnabled()) {
  console.warn("RESEND_API_KEY not set. Invitation emails will not send.");
}

export const resend = apiKey ? new Resend(apiKey) : null;

export const FROM_ADDRESS = "Hone <hello@hone.care>";

export function getResendTransport(): MinimalEmailTransport | null {
  if (process.env.KAPPA_OWNER_ACCEPTANCE === "true") {
    return { emails: { send: async (args) => (await import("./kappa-inbox")).inboxTransport.emails.send(args) } };
  }
  if (isE2eFakeResendEnabled()) {
    return createFakeResendTransport();
  }
  return resend as unknown as MinimalEmailTransport | null;
}
