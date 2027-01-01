import { ledgerPhoneArgs, loadPhoneHashKeyring } from "./phone-hash-core";


type Env = Readonly<Record<string, string | undefined>>;

export type PlainLedgerRow = { id: string; phone_e164: string };
export type HashedLedgerRow = { id: string; phone_e164: string | null; hash_key_id: string | null; phone_hash_hex: string | null };

export function planBackfill(
  rows: ReadonlyArray<PlainLedgerRow>,
  env: Env = process.env,
): { ok: true; keyId: string; fills: Array<{ id: string; hash: string }>; skipped: number } | { ok: false; reason: string } {
  const fills: Array<{ id: string; hash: string }> = [];
  let skipped = 0;
  let keyId: string | null = null;
  for (const row of rows) {
    const r = ledgerPhoneArgs(row.phone_e164, env);
    if (!r.ok) return { ok: false, reason: r.reason };
    keyId = r.args.p_active_key_id;
    const mine = r.args.p_phone_hashes.find((h) => h.key_id === r.args.p_active_key_id);
    if (!mine) {
      skipped += 1;
      continue;
    }
    fills.push({ id: row.id, hash: mine.hash });
  }
  if (keyId === null) {
    const probe = ledgerPhoneArgs("+10000000000", env);
    if (!probe.ok) return { ok: false, reason: probe.reason };
    keyId = probe.args.p_active_key_id;
  }
  return { ok: true, keyId, fills, skipped };
}

export type VerificationCounts = {
  checked: number;
  matching: number;
  differing: number;
  null_hash: number;
  unknown_key: number;
  hash_only: number;
};

export function verifyBackfill(rows: ReadonlyArray<HashedLedgerRow>, env: Env = process.env): { ok: true; counts: VerificationCounts } | { ok: false; reason: string } {
  const counts: VerificationCounts = { checked: 0, matching: 0, differing: 0, null_hash: 0, unknown_key: 0, hash_only: 0 };
  const keyring = loadPhoneHashKeyring(env);
  if (!keyring.ok) return { ok: false, reason: keyring.reason };
  const keyIds = new Set(keyring.keyring.keys.map((k) => k.id));
  for (const row of rows) {
    if (row.phone_e164 === null) {
      counts.hash_only += 1;
      if (row.hash_key_id === null || !keyIds.has(row.hash_key_id)) counts.unknown_key += 1;
      continue;
    }
    if (row.phone_hash_hex === null || row.hash_key_id === null) {
      counts.null_hash += 1;
      continue;
    }
    const r = ledgerPhoneArgs(row.phone_e164, env);
    if (!r.ok) return { ok: false, reason: r.reason };
    const want = r.args.p_phone_hashes.find((h) => h.key_id === row.hash_key_id);
    if (!want) {
      counts.unknown_key += 1;
      continue;
    }
    counts.checked += 1;
    if (want.hash === row.phone_hash_hex) counts.matching += 1;
    else counts.differing += 1;
  }
  return { ok: true, counts };
}

export type DbBackfillCounts = { total: number; plaintext_only: number; hash_only: number; both: number };

export function contractGate(db: DbBackfillCounts, v: VerificationCounts): { allowed: boolean; blockers: string[] } {
  const blockers: string[] = [];
  if (v.differing > 0) blockers.push(`${v.differing} stored hash(es) differ from the recomputed value`);
  if (v.null_hash > 0 || db.plaintext_only > 0) blockers.push(`${Math.max(v.null_hash, db.plaintext_only)} plaintext row(s) still have no hash`);
  if (v.unknown_key > 0) blockers.push(`${v.unknown_key} row(s) are hashed under a key that is not in the keyring`);
  if (v.checked !== db.both) blockers.push(`verified ${v.checked} rows but the database holds ${db.both} with both`);
  if (v.hash_only !== db.hash_only) blockers.push(`saw ${v.hash_only} hash-only rows but the database holds ${db.hash_only}`);
  if (v.matching !== v.checked) blockers.push("not every verified row matched");
  return { allowed: blockers.length === 0, blockers };
}
