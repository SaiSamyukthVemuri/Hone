import type { TwilioAccount } from "@/lib/sms/twilio-account";

// Made-up values in the shape Twilio uses, for tests of the older account, Hone's parent account and two studios' subaccounts.
export const LEGACY_SID = `AC${"1".repeat(32)}`;
export const LEGACY_TOKEN = "a".repeat(32);
export const PARENT_SID = `AC${"2".repeat(32)}`;
export const PARENT_TOKEN = "b".repeat(32);
export const US_SUB_SID = `AC${"3".repeat(32)}`;
export const US_SUB_TOKEN = "c".repeat(32);
export const CA_SUB_SID = `AC${"4".repeat(32)}`;
export const CA_SUB_TOKEN = "d".repeat(32);

export const LEGACY: TwilioAccount = { owner: "legacy" };
export const US_STUDIO_ACCOUNT: TwilioAccount = { owner: "hone", accountSid: US_SUB_SID };
export const CA_STUDIO_ACCOUNT: TwilioAccount = { owner: "hone", accountSid: CA_SUB_SID };
export const SUBACCOUNT_TOKENS: Readonly<Record<string, string>> = { [US_SUB_SID]: US_SUB_TOKEN, [CA_SUB_SID]: CA_SUB_TOKEN };

export const LEGACY_ENV = { TWILIO_ACCOUNT_SID: LEGACY_SID, TWILIO_AUTH_TOKEN: LEGACY_TOKEN } as const;
export const HONE_ENV = { TWILIO_HONE_ACCOUNT_SID: PARENT_SID, TWILIO_HONE_AUTH_TOKEN: PARENT_TOKEN } as const;
export const HONE_OPEN_ENV = { ...HONE_ENV, TWILIO_HONE_REGISTRATION_ENABLED: "true", TWILIO_HONE_SENDING_ENABLED: "true" } as const;
