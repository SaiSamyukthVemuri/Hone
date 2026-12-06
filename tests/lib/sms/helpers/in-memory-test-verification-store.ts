import {
  MAX_CODE_ATTEMPTS,
  MAX_STARTS_PER_NUMBER_PER_HOUR,
  MAX_STARTS_PER_STUDIO_PER_HOUR,
  TEST_VERIFICATION_TTL_SECONDS,
  type TestVerificationStore,
} from "@/lib/sms/test-phone-verification";

// An in-memory model of 0425's three test-number verification commands, with a virtual clock (seconds). Mirrors the SQL: owner check,
// purge of expired rows on every start, per-studio and per-number starts in the last hour (purged rows still count while their start
// is inside the hour: the SQL keeps a row until an hour after it started), a code-attempt limit, expiry, one consume.

type Row = {
  id: string;
  studioId: string;
  ownerUserId: string;
  phoneHash: string;
  hashKeyId: string;
  codeHash: string;
  createdAt: number;
  expiresAt: number;
  attempts: number;
  verifiedAt: number | null;
  consumedAt: number | null;
};

export class InMemoryTestVerificationStore implements TestVerificationStore {
  rows: Row[] = [];
  now = 0;
  private seq = 0;

  constructor(private readonly owners: Array<{ userId: string; studioId: string }>) {}

  advance(seconds: number) {
    this.now += seconds;
  }

  private purge() {
    this.rows = this.rows.filter((r) => this.now - r.createdAt < 3600);
  }

  async start(i: { studioId: string; ownerUserId: string; phoneHash: string; hashKeyId: string; codeHash: string }) {
    this.purge();
    if (!this.owners.some((o) => o.userId === i.ownerUserId && o.studioId === i.studioId)) return { result: "not_owner" as const };
    if (this.rows.filter((r) => r.studioId === i.studioId).length >= MAX_STARTS_PER_STUDIO_PER_HOUR) return { result: "rate_limited_studio" as const };
    if (this.rows.filter((r) => r.phoneHash === i.phoneHash).length >= MAX_STARTS_PER_NUMBER_PER_HOUR) return { result: "rate_limited_number" as const };
    const id = `v${++this.seq}`;
    this.rows.push({ ...i, id, createdAt: this.now, expiresAt: this.now + TEST_VERIFICATION_TTL_SECONDS, attempts: 0, verifiedAt: null, consumedAt: null });
    return { result: "started" as const, verificationId: id };
  }

  async check(i: { verificationId: string; studioId: string; ownerUserId: string; phoneHash: string; codeHash: string }) {
    const r = this.rows.find((x) => x.id === i.verificationId && x.studioId === i.studioId && x.ownerUserId === i.ownerUserId);
    if (!r) return { result: "not_found" as const };
    if (this.now >= r.expiresAt) return { result: "expired" as const };
    if (r.attempts >= MAX_CODE_ATTEMPTS) return { result: "too_many_attempts" as const };
    r.attempts += 1;
    if (r.phoneHash !== i.phoneHash || r.codeHash !== i.codeHash) return { result: "wrong_code" as const };
    r.verifiedAt = this.now;
    return { result: "verified" as const };
  }

  async consume(i: { verificationId: string; studioId: string; ownerUserId: string; phoneHash: string }) {
    const r = this.rows.find((x) => x.id === i.verificationId && x.studioId === i.studioId && x.ownerUserId === i.ownerUserId && x.phoneHash === i.phoneHash);
    if (!r || r.verifiedAt === null || r.consumedAt !== null || this.now >= r.expiresAt) return { result: "not_verified" as const };
    r.consumedAt = this.now;
    return { result: "consumed" as const };
  }
}
