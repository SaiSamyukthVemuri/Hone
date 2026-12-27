export const SMS_HASH_TEST_KEY_1 = Buffer.alloc(32, 0x11).toString("base64");
export const SMS_HASH_TEST_KEY_2 = Buffer.alloc(32, 0x22).toString("base64");
// The suites test the lasting per-number rule. The rule before the set day has its own: tests/lib/sms/shared-number-hold.test.ts.
const SHARED_NUMBER_HOLD_OVER = "2026-01-01";
export const SMS_HASH_TEST_ENV = {
  HONE_SMS_SHARED_NUMBER_HOLD_UNTIL: SHARED_NUMBER_HOLD_OVER,
  SMS_PHONE_HASH_KEYS: JSON.stringify({ k1: SMS_HASH_TEST_KEY_1 }),
  SMS_PHONE_HASH_ACTIVE_KEY: "k1",
};
