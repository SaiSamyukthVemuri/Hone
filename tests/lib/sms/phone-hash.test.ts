import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  PHONE_HASH_DOMAIN,
  ledgerPhoneArgs,
  loadPhoneHashKeyring,
} from "@/lib/sms/phone-hash";
import { SMS_HASH_TEST_KEY_1, SMS_HASH_TEST_KEY_2 } from "@/tests/stubs/sms-hash-test-env";

// HON-93 keyed hash: the one module that turns a phone number into the hashes the ledger stores and matches.
// SYNTHETIC test keys only (tests/stubs/sms-hash-test-env.ts).

const env = (keys: Record<string, string>, active: string | undefined) => ({
  SMS_PHONE_HASH_KEYS: JSON.stringify(keys),
  ...(active === undefined ? {} : { SMS_PHONE_HASH_ACTIVE_KEY: active }),
});
const P = "+16475551234";
const hmac = (key: string, input: string) => createHmac("sha256", Buffer.from(key, "base64")).update(input).digest("hex");

describe("the keyring", () => {
  it("loads every key in the map and the active id", () => {
    const r = loadPhoneHashKeyring(env({ k1: SMS_HASH_TEST_KEY_1, k2: SMS_HASH_TEST_KEY_2 }, "k2"));
    expect(r.ok && r.keyring.activeKeyId).toBe("k2");
    expect(r.ok && r.keyring.keys.map((k) => k.id).sort()).toEqual(["k1", "k2"]);
  });
  it("a missing, empty, malformed or wrong-size key, an unknown active id, or no active id all refuse (fail closed)", () => {
    const bad: Array<Record<string, string | undefined>> = [
      {},
      { SMS_PHONE_HASH_KEYS: "", SMS_PHONE_HASH_ACTIVE_KEY: "k1" },
      { SMS_PHONE_HASH_KEYS: "not json", SMS_PHONE_HASH_ACTIVE_KEY: "k1" },
      { SMS_PHONE_HASH_KEYS: "[]", SMS_PHONE_HASH_ACTIVE_KEY: "k1" },
      { SMS_PHONE_HASH_KEYS: "{}", SMS_PHONE_HASH_ACTIVE_KEY: "k1" },
      env({ k1: Buffer.alloc(16).toString("base64") }, "k1"),
      env({ k1: "!!!not base64!!!" }, "k1"),
      env({ k1: SMS_HASH_TEST_KEY_1 }, "k9"),
      env({ k1: SMS_HASH_TEST_KEY_1 }, undefined),
      env({ "K 1": SMS_HASH_TEST_KEY_1 }, "K 1"),
    ];
    for (const e of bad) expect(loadPhoneHashKeyring(e).ok, JSON.stringify(e)).toBe(false);
  });
  it("never puts a key in its refusal", () => {
    const r = loadPhoneHashKeyring(env({ k1: SMS_HASH_TEST_KEY_1 }, "k9"));
    expect(JSON.stringify(r)).not.toContain(SMS_HASH_TEST_KEY_1);
  });
});

describe("the hash", () => {
  it("is HMAC-SHA-256 over the fixed purpose prefix plus the E.164 number (domain separation)", () => {
    expect(PHONE_HASH_DOMAIN).toBe("hone:sms-keyword-ledger:v1:");
    const r = ledgerPhoneArgs(P, env({ k1: SMS_HASH_TEST_KEY_1 }, "k1"));
    expect(r.ok && r.args.p_phone_hashes).toEqual([{ key_id: "k1", hash: hmac(SMS_HASH_TEST_KEY_1, `${PHONE_HASH_DOMAIN}${P}`) }]);
    // a number hashed WITHOUT the prefix is a different value
    expect(r.ok && r.args.p_phone_hashes[0].hash).not.toBe(hmac(SMS_HASH_TEST_KEY_1, P));
  });
  it("is one value for every written form of one number, and a different one for another number", () => {
    const e = env({ k1: SMS_HASH_TEST_KEY_1 }, "k1");
    const h = (raw: string) => {
      const r = ledgerPhoneArgs(raw, e);
      return r.ok ? r.args.p_phone_hashes[0]?.hash : "refused";
    };
    expect(h("(647) 555-1234")).toBe(h(P));
    expect(h("+1 647 555 1234")).toBe(h(P));
    expect(h("+16475551235")).not.toBe(h(P));
  });
  it("depends on the key", () => {
    const a = ledgerPhoneArgs(P, env({ k1: SMS_HASH_TEST_KEY_1 }, "k1"));
    const b = ledgerPhoneArgs(P, env({ k1: SMS_HASH_TEST_KEY_2 }, "k1"));
    expect(a.ok && b.ok && a.args.p_phone_hashes[0].hash !== b.args.p_phone_hashes[0].hash).toBe(true);
  });
  it("an unaddressable number has no hashes (SQL answers 'no usable phone') but the keyring is still required", () => {
    const e = env({ k1: SMS_HASH_TEST_KEY_1 }, "k1");
    const r = ledgerPhoneArgs("not a number", e);
    expect(r.ok && r.args.p_phone_hashes).toEqual([]);
    expect(ledgerPhoneArgs("not a number", {}).ok).toBe(false);
  });
});

describe("key rotation: hash under EVERY key, write under the active one", () => {
  it("returns a hash per key in the keyring, the ids of the keyring, and the active id", () => {
    const r = ledgerPhoneArgs(P, env({ k1: SMS_HASH_TEST_KEY_1, k2: SMS_HASH_TEST_KEY_2 }, "k2"));
    expect(r.ok && r.args.p_active_key_id).toBe("k2");
    expect(r.ok && r.args.p_key_ids.slice().sort()).toEqual(["k1", "k2"]);
    expect(r.ok && r.args.p_phone_hashes.map((h) => h.key_id).sort()).toEqual(["k1", "k2"]);
    expect(r.ok && r.args.p_phone_hashes.find((h) => h.key_id === "k1")?.hash).toBe(hmac(SMS_HASH_TEST_KEY_1, `${PHONE_HASH_DOMAIN}${P}`));
    expect(r.ok && r.args.p_phone_hashes.find((h) => h.key_id === "k2")?.hash).toBe(hmac(SMS_HASH_TEST_KEY_2, `${PHONE_HASH_DOMAIN}${P}`));
  });
});

describe("the published synthetic test keys never run in a deployed environment", () => {
  for (const vercelEnv of ["production", "preview"]) {
    it(`VERCEL_ENV=${vercelEnv}: either published test key refuses, naming no value`, () => {
      for (const k of [SMS_HASH_TEST_KEY_1, SMS_HASH_TEST_KEY_2]) {
        const r = loadPhoneHashKeyring({ ...env({ k1: k }, "k1"), VERCEL_ENV: vercelEnv });
        expect(r).toEqual({ ok: false, reason: "test_key_refused" });
        expect(JSON.stringify(r)).not.toContain(k);
        expect(ledgerPhoneArgs(P, { ...env({ k1: k }, "k1"), VERCEL_ENV: vercelEnv }).ok).toBe(false);
      }
    });
    it(`VERCEL_ENV=${vercelEnv}: a test key as a NON-active member of the ring refuses too`, () => {
      const real = Buffer.alloc(32, 0x5a).toString("base64");
      const r = loadPhoneHashKeyring({ ...env({ k1: SMS_HASH_TEST_KEY_1, k2: real }, "k2"), VERCEL_ENV: vercelEnv });
      expect(r).toEqual({ ok: false, reason: "test_key_refused" });
    });
    it(`VERCEL_ENV=${vercelEnv}: a real key loads`, () => {
      const real = Buffer.alloc(32, 0x5a).toString("base64");
      expect(loadPhoneHashKeyring({ ...env({ k1: real }, "k1"), VERCEL_ENV: vercelEnv }).ok).toBe(true);
    });
  }
  it("off a Vercel deployment (CI, local, development) the synthetic keys still load", () => {
    for (const v of [undefined, "development"]) {
      expect(loadPhoneHashKeyring({ ...env({ k1: SMS_HASH_TEST_KEY_1 }, "k1"), ...(v ? { VERCEL_ENV: v } : {}) }).ok).toBe(true);
    }
  });
});
