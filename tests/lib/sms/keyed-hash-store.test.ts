import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  checkAppointmentSmsPermission,
  noteProviderOptOut,
  readSmsPermissionFacts,
  readStopEventState,
  recordSmsKeyword,
} from "@/lib/sms/consent-ledger-store";
import { ledgerPhoneArgs } from "@/lib/sms/phone-hash";
import { SMS_HASH_TEST_ENV, SMS_HASH_TEST_KEY_1, SMS_HASH_TEST_KEY_2 } from "@/tests/stubs/sms-hash-test-env";
const P = "+16475551234";
const SENDER = "+16045550100";
const FACTS = { phone: P, purposes: ["appointment_reminders"], unworded_consent: false, keywords: [] };
function admin(answer: unknown = FACTS) {
  const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const client = {
    rpc(fn: string, args: Record<string, unknown>) {
      calls.push({ fn, args });
      return Promise.resolve({ data: answer, error: null });
    },
    from() {
      throw new Error("no table read expected");
    },
  } as unknown as SupabaseClient;
  return { client, calls };
}
const saved = { keys: process.env.SMS_PHONE_HASH_KEYS, active: process.env.SMS_PHONE_HASH_ACTIVE_KEY };
beforeEach(() => {
  process.env.SMS_PHONE_HASH_KEYS = SMS_HASH_TEST_ENV.SMS_PHONE_HASH_KEYS;
  process.env.SMS_PHONE_HASH_ACTIVE_KEY = SMS_HASH_TEST_ENV.SMS_PHONE_HASH_ACTIVE_KEY;
});
afterEach(() => {
  for (const [k, v] of [["SMS_PHONE_HASH_KEYS", saved.keys], ["SMS_PHONE_HASH_ACTIVE_KEY", saved.active]] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});
const noKey = () => {
  delete process.env.SMS_PHONE_HASH_KEYS;
  delete process.env.SMS_PHONE_HASH_ACTIVE_KEY;
};
describe("every ledger command hands SQL the hashes, and never a hash-less call", () => {
  it("the permission read, the keyword write, the provider STOP and the STOP state all carry hashes, the active key and the key list", async () => {
    const a = admin();
    await readSmsPermissionFacts(a.client, "studio-1", P);
    await recordSmsKeyword(a.client, { sender: SENDER, phone: P, kind: "stop", messageSid: "SM1" });
    await readStopEventState(a.client, "SM1", P);
    await noteProviderOptOut(a.client, P, { ok: false, providerErrorCode: 21610 }, SENDER);
    const want = ledgerPhoneArgs(P);
    expect(want.ok).toBe(true);
    for (const c of a.calls) {
      expect(c.args.p_phone_hashes, c.fn).toEqual(want.ok && want.args.p_phone_hashes);
      if (c.fn !== "sms_send_permission_facts" && c.fn !== "sms_stop_event_state") {
        expect(c.args.p_active_key_id, c.fn).toBe("k1");
      }
      if (c.fn !== "sms_stop_event_state") expect(c.args.p_key_ids, c.fn).toEqual(["k1"]);
    }
    expect(a.calls.map((c) => c.fn)).toEqual(["sms_send_permission_facts", "record_sms_keyword", "sms_stop_event_state", "record_sms_provider_stop"]);
  });
  it("a rotated keyring sends a hash under EVERY key and writes under the active one", async () => {
    process.env.SMS_PHONE_HASH_KEYS = JSON.stringify({ k1: SMS_HASH_TEST_KEY_1, k2: SMS_HASH_TEST_KEY_2 });
    process.env.SMS_PHONE_HASH_ACTIVE_KEY = "k2";
    const a = admin();
    await recordSmsKeyword(a.client, { sender: SENDER, phone: P, kind: "start", messageSid: "SM2" });
    const args = a.calls[0].args;
    expect((args.p_phone_hashes as Array<{ key_id: string }>).map((h) => h.key_id).sort()).toEqual(["k1", "k2"]);
    expect(args.p_active_key_id).toBe("k2");
    expect((args.p_key_ids as string[]).slice().sort()).toEqual(["k1", "k2"]);
  });
  it("the plaintext number is still passed where the consent and client tables need it", async () => {
    const a = admin();
    await readSmsPermissionFacts(a.client, "studio-1", P);
    expect(a.calls[0].args.p_phone).toBe(P);
  });
});
describe("PROOF 2 (review P1, no env var in the same deploy): no key at all is plaintext mode, as before 0423; half a key fails closed", () => {
  const HASH_ARGS = ["p_phone_hashes", "p_key_ids", "p_active_key_id"];
  it("no key: the permission read, keyword writes, STOP state and a provider 21610 send #1941's plaintext arguments only", async () => {
    noKey();
    const a = admin();
    expect(await readSmsPermissionFacts(a.client, "studio-1", P)).toMatchObject({ ok: true });
    expect(await recordSmsKeyword(a.client, { sender: SENDER, phone: P, kind: "stop", messageSid: "SM3" })).toBe("error");
    await readStopEventState(a.client, "SM5", P);
    await noteProviderOptOut(a.client, P, { ok: false, providerErrorCode: 21610 }, SENDER);
    expect(a.calls.map((c) => c.fn)).toEqual(["sms_send_permission_facts", "record_sms_keyword", "sms_stop_event_state", "record_sms_provider_stop"]);
    for (const c of a.calls) expect(Object.keys(c.args).filter((k) => HASH_ARGS.includes(k)), c.fn).toEqual([]);
    expect(a.calls[0]!.args).toEqual({ p_studio_id: "studio-1", p_phone: P });
  });
  it("half a key (one of the two variables set) fails closed and sends no command", async () => {
    for (const [keys, active] of [[SMS_HASH_TEST_ENV.SMS_PHONE_HASH_KEYS, undefined], [undefined, "k1"]] as const) {
      if (keys === undefined) delete process.env.SMS_PHONE_HASH_KEYS;
      else process.env.SMS_PHONE_HASH_KEYS = keys;
      if (active === undefined) delete process.env.SMS_PHONE_HASH_ACTIVE_KEY;
      else process.env.SMS_PHONE_HASH_ACTIVE_KEY = active;
      const a = admin();
      expect(await readSmsPermissionFacts(a.client, "studio-1", P)).toEqual({ ok: false });
      expect(await recordSmsKeyword(a.client, { sender: SENDER, phone: P, kind: "start", messageSid: "SM4" })).toBe("error");
      expect(a.calls).toEqual([]);
    }
  });
  it("an unusable keyring (malformed, wrong size, unknown active id) is the same as none", async () => {
    for (const [keys, active] of [
      ["not json", "k1"],
      [JSON.stringify({ k1: Buffer.alloc(8).toString("base64") }), "k1"],
      [JSON.stringify({ k1: SMS_HASH_TEST_KEY_1 }), "k9"],
    ] as const) {
      process.env.SMS_PHONE_HASH_KEYS = keys;
      process.env.SMS_PHONE_HASH_ACTIVE_KEY = active;
      const a = admin();
      expect(await readSmsPermissionFacts(a.client, "studio-1", P)).toEqual({ ok: false });
      expect(a.calls).toEqual([]);
    }
  });
  it("a hash_key_id the keyring does not hold (SQL says keyring_gap) is a fail-closed read, however sendable the rest looks", async () => {
    const a = admin({ ...FACTS, keyring_gap: true });
    expect(await readSmsPermissionFacts(a.client, "studio-1", P)).toEqual({ ok: false });
    expect(await checkAppointmentSmsPermission(admin({ ...FACTS, keyring_gap: true }).client, { studioId: "studio-1", phone: P, smsType: "reminder_24h", sender: SENDER, rowConsentAt: null })).toEqual({
      ok: false,
      reason: "permission_read_failed",
    });
    expect((await readSmsPermissionFacts(admin().client, "studio-1", P)).ok).toBe(true);
  });
  it("a replacement key does not re-enable sending while the ledger holds a hash under the lost key", async () => {
    process.env.SMS_PHONE_HASH_KEYS = JSON.stringify({ k2: SMS_HASH_TEST_KEY_2 });
    process.env.SMS_PHONE_HASH_ACTIVE_KEY = "k2";
    expect(await readSmsPermissionFacts(admin({ ...FACTS, keyring_gap: true }).client, "studio-1", P)).toEqual({ ok: false });
  });
});
