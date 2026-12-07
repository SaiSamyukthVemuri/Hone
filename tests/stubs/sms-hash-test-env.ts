export const SMS_HASH_TEST_KEY_1 = Buffer.alloc(32, 0x11).toString("base64");
export const SMS_HASH_TEST_KEY_2 = Buffer.alloc(32, 0x22).toString("base64");
export const SMS_HASH_TEST_ENV = {
  SMS_PHONE_HASH_KEYS: JSON.stringify({ k1: SMS_HASH_TEST_KEY_1 }),
  SMS_PHONE_HASH_ACTIVE_KEY: "k1",
};
