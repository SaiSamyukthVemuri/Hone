import {
  MAX_STARTS_PER_NUMBER_PER_HOUR,
  MAX_STARTS_PER_STUDIO_PER_HOUR,
  TEST_VERIFICATION_TTL_SECONDS,
  type TestVerificationStore,
} from "@/lib/sms/test-phone-verification";

// An in-memory model of 0429's four test-number verification commands, with a virtual clock (seconds). Mirrors the SQL: owner check,
// purge of rows an hour after they started, per-studio and per-number starts in the last hour, the ten-minute window, one consume.
// No code and no attempt count: Twilio Verify owns those.

type Row = {
  id: string;
  studioId: string;
  ownerUserId: string;
  phoneHash: string;
  hashKeyId: string;
  createdAt: number;
  expiresAt: number;
  verifiedAt: number | null;
  consumedAt: number | null;
};
type Bound = { verificationId: string; studioId: string; ownerUserId: string; phoneHash: string };

export class InMemoryTestVerificationStore implements TestVerificationStore {
  rows: Row[] = [];
  now = 0;
  private seq = 0;

  constructor(private readonly owners: Array<{ userId: string; studioId: string }>) {}

  advance(seconds: number) {
    this.now += seconds;
  }

  private find(i: Bound) {
    return this.rows.find((x) => x.id === i.verificationId && x.studioId === i.studioId && x.ownerUserId === i.ownerUserId && x.phoneHash === i.phoneHash);
  }

  async start(i: { studioId: string; ownerUserId: string; phoneHash: string; hashKeyId: string }) {
    if (!this.owners.some((o) => o.userId === i.ownerUserId && o.studioId === i.studioId)) return { result: "not_owner" as const };
    this.rows = this.rows.filter((r) => this.now - r.createdAt < 3600);
    if (this.rows.filter((r) => r.studioId === i.studioId).length >= MAX_STARTS_PER_STUDIO_PER_HOUR) return { result: "rate_limited_studio" as const };
    if (this.rows.filter((r) => r.phoneHash === i.phoneHash).length >= MAX_STARTS_PER_NUMBER_PER_HOUR) return { result: "rate_limited_number" as const };
    const id = `v${++this.seq}`;
    this.rows.push({ ...i, id, createdAt: this.now, expiresAt: this.now + TEST_VERIFICATION_TTL_SECONDS, verifiedAt: null, consumedAt: null });
    return { result: "started" as const, verificationId: id };
  }

  async pending(i: Bound) {
    const r = this.find(i);
    if (!r || r.consumedAt !== null) return { result: "not_found" as const };
    return { result: this.now >= r.expiresAt ? ("expired" as const) : ("pending" as const) };
  }

  async approve(i: Bound) {
    const r = this.find(i);
    if (!r || r.consumedAt !== null) return { result: "not_found" as const };
    if (this.now >= r.expiresAt) return { result: "expired" as const };
    r.verifiedAt = this.now;
    return { result: "verified" as const };
  }

  async consume(i: Bound) {
    const r = this.find(i);
    if (!r || r.verifiedAt === null || r.consumedAt !== null || this.now >= r.expiresAt) return { result: "not_verified" as const };
    r.consumedAt = this.now;
    return { result: "consumed" as const };
  }
}
