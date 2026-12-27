import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { adminQuery, asUser, closePool } from "./helpers/harness";
import { dropSynthStudio, seedSynthStudioB, type SynthStudio } from "./helpers/synth-fleet";

const OWNER_ONLY = [
  "card_added",
  "card_replaced",
  "waitlist_offer_declined",
  "waitlist_withdrawal_requested",
  "appointment_handed_over",
  "texting_ready",
  "texting_needs_changes",
  "texting_update",
] as const;
const MEMBER_TYPES = ["new_booking", "appointment_cancelled"] as const;

let S: SynthStudio;
let other: SynthStudio | null = null;
const owner = () => S.practitioners[0];
const nonOwners = () => S.practitioners.slice(1);

beforeEach(async () => {
  S = await seedSynthStudioB();
});
afterEach(async () => {
  if (other) await dropSynthStudio(other);
  other = null;
  if (S) await dropSynthStudio(S);
});
afterAll(closePool);

const seedNote = async (eventType: string) => {
  const key = `owner-only-test:${randomUUID()}`;
  await adminQuery(
    `insert into public.practitioner_notifications (studio_id, practitioner_id, event_type, title, body, href, dedupe_key)
     values ($1, null, $2, 'Synthetic', 'A synthetic notification.', '/calendar', $3)`,
    [S.studioId, eventType, key],
  );
  return key;
};
const READ = `select count(*)::int n from public.practitioner_notifications where dedupe_key = $1`;
const MARK = `with u as (update public.practitioner_notifications set read_at = now() where dedupe_key = $1 returning 1)
              select count(*)::int n from u`;
const count = async (userId: string, sql: string, key: string) =>
  (await asUser(userId, (q) => q(sql, [key]))).rows[0].n as number;
const readAt = async (key: string) =>
  (await adminQuery(`select read_at from public.practitioner_notifications where dedupe_key = $1`, [key])).rows[0].read_at;

describe("HON-33: owner-only notification types are owner-only in the database", () => {
  it.each(OWNER_ONLY)("%s: a same-studio member who is not an owner reads and marks read nothing; the owner does both", async (type) => {
    const key = await seedNote(type);
    expect(nonOwners().length).toBeGreaterThan(0);
    for (const p of nonOwners()) {
      expect(await count(p.userId, READ, key), `${p.role} reads`).toBe(0);
      expect(await count(p.userId, MARK, key), `${p.role} marks read`).toBe(0);
    }
    expect(await readAt(key)).toBeNull();
    expect(await count(owner().userId, READ, key)).toBe(1);
    expect(await count(owner().userId, MARK, key)).toBe(1);
    expect(await readAt(key)).not.toBeNull();
  });
  it.each(MEMBER_TYPES)("%s: every studio member keeps read and mark-read access", async (type) => {
    for (const p of [owner(), ...nonOwners()]) {
      const key = await seedNote(type);
      expect(await count(p.userId, READ, key), `${p.role} reads`).toBe(1);
      expect(await count(p.userId, MARK, key), `${p.role} marks read`).toBe(1);
    }
  });
  it("another studio's owner and members read and mark nothing, of any type", async () => {
    other = await seedSynthStudioB();
    for (const type of [...OWNER_ONLY, ...MEMBER_TYPES]) {
      const key = await seedNote(type);
      for (const p of other.practitioners) {
        expect(await count(p.userId, READ, key), `${type} ${p.role} reads`).toBe(0);
        expect(await count(p.userId, MARK, key), `${type} ${p.role} marks read`).toBe(0);
      }
      expect(await readAt(key)).toBeNull();
    }
  });
});
