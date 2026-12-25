// Made-up values in the shape Twilio uses, for tests of the two-account routing.
export const US_ACCOUNT_SID = `AC${"2".repeat(32)}`;
export const US_AUTH_TOKEN = "b".repeat(32);
export const CA_ACCOUNT_SID = `AC${"1".repeat(32)}`;
export const CA_AUTH_TOKEN = "a".repeat(32);

export const US_ACCOUNT_ENV = { TWILIO_US_ACCOUNT_SID: US_ACCOUNT_SID, TWILIO_US_AUTH_TOKEN: US_AUTH_TOKEN } as const;
export const US_OPEN_ENV = { ...US_ACCOUNT_ENV, TWILIO_US_REGISTRATION_ENABLED: "true", TWILIO_US_SENDING_ENABLED: "true" } as const;
export const CA_ACCOUNT_ENV = { TWILIO_ACCOUNT_SID: CA_ACCOUNT_SID, TWILIO_AUTH_TOKEN: CA_AUTH_TOKEN } as const;
