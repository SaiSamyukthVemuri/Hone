import { LEGACY_ACCOUNT, type TwilioAccount } from "./twilio-account";

export const SHARED_NUMBER_ACCOUNT: TwilioAccount = LEGACY_ACCOUNT;

// Security: a STOP to a shared number reaches every studio on it, so none may join the older account's.
export const sharedNumberTakesStudios = (): boolean => SHARED_NUMBER_ACCOUNT.owner !== "legacy";
