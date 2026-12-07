import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  adminQuery,
  closePool,
  seedStudio,
  type SeededStudio,
} from "./helpers/harness";
import { randomUUID } from "node:crypto";
// Security: the DB lane cannot run the TS reader; the reader half of this parity proof lives in tests/lib/booking/.
let s: SeededStudio;
const PREV_START = "2030-06-11T23:00:00Z";
const PREV_END = "2030-06-11T23:50:00Z";
const MIDNIGHT = "2030-06-12T00:00:00Z";
const MIDNIGHT_END = "2030-06-12T01:00:00Z";
const AFTER_BUFFER = "2030-06-12T00:20:00Z";
const AFTER_BUFFER_END = "2030-06-12T01:20:00Z";
const BUFFER = 30;
beforeAll(async () => {
  s = await seedStudio("midnight-buffer");
  await adminQuery(
    `update public.studios set buffer_minutes = $2 where id = $1`,
    [s.studioId, BUFFER],
  );
  await adminQuery(
    `insert into public.appointments
       (id, studio_id, client_id, starts_at, ends_at, duration_minutes, status)
     values ($1, $2, $3, $4, $5, 50, 'confirmed')`,
    [randomUUID(), s.studioId, s.clientId, PREV_START, PREV_END],
  );
});
afterAll(async () => {
  await closePool();
});
function book(startsAt: string, endsAt: string) {
  return adminQuery(
    `insert into public.appointments
       (id, studio_id, client_id, starts_at, ends_at, duration_minutes, status)
     values ($1, $2, $3, $4, $5, 60, 'confirmed')`,
    [randomUUID(), s.studioId, s.clientId, startsAt, endsAt],
  );
}
describe("WAIT-v4 PR0 · the buffer that crosses local midnight is real", () => {
  it("the prior appointment's protected end reaches PAST midnight", async () => {
    const res = await adminQuery(
      `select blocked_ends_at, buffer_minutes_snapshot as snap
         from public.appointments
        where studio_id = $1 and starts_at = $2`,
      [s.studioId, PREV_START],
    );
    const rows = res.rows as Array<{ blocked_ends_at: string; snap: number }>;
    expect(rows.length).toBe(1);
    expect(Number(rows[0]!.snap)).toBe(BUFFER);
    expect(
      new Date(rows[0]!.blocked_ends_at).toISOString(),
      "blocked_ends_at must be ends_at + buffer, i.e. 00:20 the NEXT day",
    ).toBe(new Date(AFTER_BUFFER).toISOString());
  });
  it("REFUSES midnight — the start the generator used to offer", async () => {
    await expect(book(MIDNIGHT, MIDNIGHT_END)).rejects.toMatchObject({
      code: "HB001",
    });
  });
  it("ACCEPTS the protected end itself, so the repair withheld nothing extra", async () => {
    await expect(book(AFTER_BUFFER, AFTER_BUFFER_END)).resolves.toBeDefined();
  });
});
