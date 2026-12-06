import { describe, expect, it } from "vitest";
import { hashPhoneUnderKey, ledgerPhoneArgs } from "@/lib/sms/phone-hash";
import { contractGate, planBackfill, verifyBackfill, type HashedLedgerRow } from "@/lib/sms/phone-hash-backfill";
import { SMS_HASH_TEST_ENV, SMS_HASH_TEST_KEY_1, SMS_HASH_TEST_KEY_2 } from "@/tests/stubs/sms-hash-test-env";

// HON-93 keyed hash, proof 4 (unit side): the backfill plan and the verification that gates removing the plaintext. SYNTHETIC keys only.

const ENV = SMS_HASH_TEST_ENV;
const ROTATED = { SMS_PHONE_HASH_KEYS: JSON.stringify({ k1: SMS_HASH_TEST_KEY_1, k2: SMS_HASH_TEST_KEY_2 }), SMS_PHONE_HASH_ACTIVE_KEY: "k2" };
const P1 = "+16475551234";
const P2 = "+16045550100";
const hashOf = (phone: string, env = ENV) => {
  const r = ledgerPhoneArgs(phone, env);
  if (!r.ok) throw new Error("keyring");
  return r.args.p_phone_hashes.find((h) => h.key_id === r.args.p_active_key_id)!.hash;
};

describe("the backfill plan", () => {
  it("hashes each plaintext row under the active key, with the very hash the send path computes", () => {
    const plan = planBackfill([{ id: "a", phone_e164: P1 }, { id: "b", phone_e164: P2 }], ENV);
    expect(plan).toEqual({ ok: true, keyId: "k1", skipped: 0, fills: [{ id: "a", hash: hashOf(P1) }, { id: "b", hash: hashOf(P2) }] });
  });
  it("uses the ACTIVE key after a rotation", () => {
    const plan = planBackfill([{ id: "a", phone_e164: P1 }], ROTATED);
    expect(plan.ok && plan.keyId).toBe("k2");
    expect(plan.ok && plan.fills[0].hash).toBe(hashOf(P1, ROTATED));
  });
  it("refuses with no usable key, and plans nothing", () => {
    expect(planBackfill([{ id: "a", phone_e164: P1 }], {}).ok).toBe(false);
    expect(planBackfill([], {}).ok).toBe(false);
  });
  it("never puts a number in its result", () => {
    expect(JSON.stringify(planBackfill([{ id: "a", phone_e164: P1 }], ENV))).not.toContain(P1.slice(1));
  });
});

describe("the verification pass", () => {
  const row = (id: string, phone: string | null, keyId: string | null, hex: string | null): HashedLedgerRow => ({ id, phone_e164: phone, hash_key_id: keyId, phone_hash_hex: hex });
  it("counts every correctly hashed row as matching and none as differing", () => {
    const v = verifyBackfill([row("a", P1, "k1", hashOf(P1)), row("b", P2, "k1", hashOf(P2))], ENV);
    expect(v).toEqual({ ok: true, counts: { checked: 2, matching: 2, differing: 0, null_hash: 0, unknown_key: 0, hash_only: 0 } });
  });
  it("a deliberately wrong stored hash shows as 1 differing (so the gate can fail)", () => {
    const wrong = hashPhoneUnderKey(Buffer.from(SMS_HASH_TEST_KEY_2, "base64"), P2);
    const v = verifyBackfill([row("a", P1, "k1", hashOf(P1)), row("b", P2, "k1", wrong)], ENV);
    expect(v.ok && v.counts).toEqual({ checked: 2, matching: 1, differing: 1, null_hash: 0, unknown_key: 0, hash_only: 0 });
  });
  it("a plaintext row with no hash is null_hash; a row under a key not in the keyring is unknown_key; a hash-only row is counted, not recomputed", () => {
    const v = verifyBackfill([row("a", P1, null, null), row("b", P2, "k9", "00".repeat(32)), row("c", null, "k1", hashOf(P1))], ENV);
    expect(v.ok && v.counts).toEqual({ checked: 0, matching: 0, differing: 0, null_hash: 1, unknown_key: 1, hash_only: 1 });
  });
  // Codex 4817536069: a hash-only row under a key the operator's keyring lacks is unknown-key coverage too; it must shut the gate.
  it("a HASH-ONLY row under a key not in the keyring is unknown_key", () => {
    const v = verifyBackfill([row("a", P1, "k1", hashOf(P1)), row("h", null, "k9", "00".repeat(32))], ENV);
    expect(v.ok && v.counts).toEqual({ checked: 1, matching: 1, differing: 0, null_hash: 0, unknown_key: 1, hash_only: 1 });
    expect(contractGate({ total: 2, plaintext_only: 0, hash_only: 1, both: 1 }, (v as { ok: true; counts: Parameters<typeof contractGate>[1] }).counts).allowed).toBe(false);
  });
  it("rows hashed under an older key still verify after a rotation (the keyring keeps it)", () => {
    const v = verifyBackfill([row("a", P1, "k1", hashOf(P1))], ROTATED);
    expect(v.ok && v.counts.matching).toBe(1);
  });
  it("refuses with no usable key", () => {
    expect(verifyBackfill([row("a", P1, "k1", hashOf(P1))], {}).ok).toBe(false);
  });
});

describe("the contract gate (dropping the plaintext is proposed only after a verified backfill)", () => {
  const clean = { checked: 2, matching: 2, differing: 0, null_hash: 0, unknown_key: 0, hash_only: 0 };
  const db = { total: 2, plaintext_only: 0, hash_only: 0, both: 2 };
  it("opens only on a clean pass whose counts agree with the database's", () => {
    expect(contractGate(db, clean)).toEqual({ allowed: true, blockers: [] });
  });
  it.each([
    ["a differing hash", { ...clean, matching: 1, differing: 1 }, db],
    ["a null hash found by the pass", { ...clean, null_hash: 1 }, db],
    ["a plaintext-only row in the database counts", clean, { ...db, plaintext_only: 1, total: 3 }],
    ["an unknown key", { ...clean, unknown_key: 1 }, db],
    ["a pass that checked fewer rows than the database holds", { ...clean, checked: 1, matching: 1 }, db],
    ["a pass that did not see every hash-only row the database holds", clean, { ...db, hash_only: 1, total: 3 }],
  ])("stays shut on %s", (_label, v, counts) => {
    const r = contractGate(counts, v);
    expect(r.allowed).toBe(false);
    expect(r.blockers.length).toBeGreaterThan(0);
  });
});
