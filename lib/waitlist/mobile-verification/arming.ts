import "server-only";
import { twilioCredentials } from "@/lib/sms/twilio-account";

const REAL_PROVIDER_FLAG = "HONE_MOBILE_VERIFICATION_LIVE";
const VERIFY_SERVICE_SID = "TWILIO_VERIFY_SERVICE_SID";

export function liveMobileVerificationArmed(): boolean {
  return (
    process.env[REAL_PROVIDER_FLAG] === "true" &&
    twilioCredentials("ca") !== null &&
    Boolean(process.env[VERIFY_SERVICE_SID])
  );
}
