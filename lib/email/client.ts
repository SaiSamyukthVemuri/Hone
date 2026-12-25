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

// Security: only the two senders of Hone's subscription emails say "subscription", so a studio's text never can.
export function getResendTransport(mail?: "subscription"): MinimalEmailTransport | null {
  if (process.env.KAPPA_OWNER_ACCEPTANCE === "true") {
    if (
      isE2eFakeResendEnabled() &&
      /^http:\/\/127\.0\.0\.1:[0-9]+$/.test(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "") &&
      process.env.RESEND_API_KEY === "re_dummy_resend_key"
    ) {
      return createFakeResendTransport();
    }
    return { emails: { send: async (args, options) => {
      const kappa = await import("./kappa-inbox");
      const key = process.env.RESEND_API_KEY;
      return key && mail === "subscription" && kappa.isSubscriptionTestMail(args)
        ? (new Resend(key) as unknown as MinimalEmailTransport).emails.send(args, options)
        : kappa.inboxTransport.emails.send(args);
    } } };
  }
  if (isE2eFakeResendEnabled()) {
    return createFakeResendTransport();
  }
  return resend as unknown as MinimalEmailTransport | null;
}
