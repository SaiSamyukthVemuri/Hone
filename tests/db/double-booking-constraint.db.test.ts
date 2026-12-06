import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  adminQuery,
  closePool,
  seedStudio,
  type SeededStudio,
} from "./helpers/harness";
import { randomUUID } from "node:crypto";

let s: SeededStudio;

beforeAll(async () => {
  s = await seedStudio("overlap");
  await adminQuery(`update public.studios set buffer_minutes = 0 where id = $1`, [
    s.studioId,
  ]);
});

afterAll(async () => {
  await closePool();
});

function insertAppointment(input: {
  studioId: string;
  clientId: string;
  startsAt: string;
  endsAt: string;
  status?: string;
}) {
  return adminQuery(
    `insert into public.appointments
       (id, studio_id, client_id, starts_at, ends_at, duration_minutes,
        buffer_minutes_snapshot, blocked_ends_at, status)
     values ($1, $2, $3, $4, $5, 60, 0, $5, $6)`,
    [
      randomUUID(),
      input.studioId,
      input.clientId,
      input.startsAt,
      input.endsAt,
      input.status ?? "confirmed",
    ],
  );
}

describe("E: overlapping confirmed appointments are structurally impossible", () => {
  const T10 = "2030-01-15T10:00:00Z";
  const T11 = "2030-01-15T11:00:00Z";
  const T1030 = "2030-01-15T10:30:00Z";
  const T1130 = "2030-01-15T11:30:00Z";

  it("first confirmed insert succeeds; overlapping second fails with exclusion error 23P01", async () => {
    const first = await insertAppointment({
      studioId: s.studioId,
      clientId: s.clientId,
      startsAt: T10,
      endsAt: T11,
    });
    expect(first.rowCount).toBe(1);

    await expect(
      insertAppointment({
        studioId: s.studioId,
        clientId: s.clientId,
        startsAt: T1030,
        endsAt: T1130,
      }),
    ).rejects.toMatchObject({ code: "23P01" });
  });

  it("a back-to-back appointment (touching, not overlapping) is allowed", async () => {
    const second = await insertAppointment({
      studioId: s.studioId,
      clientId: s.clientId,
      startsAt: T11,
      endsAt: "2030-01-15T12:00:00Z",
    });
    expect(second.rowCount).toBe(1);
  });

  it("the studio buffer extends the blocked range (trigger-snapshotted)", async () => {
    const buffered = await seedStudio("overlap-buffered");
    await adminQuery(
      `update public.studios set buffer_minutes = 15 where id = $1`,
      [buffered.studioId],
    );
    const first = await insertAppointment({
      studioId: buffered.studioId,
      clientId: buffered.clientId,
      startsAt: T10,
      endsAt: T11,
    });
    expect(first.rowCount).toBe(1);
    await expect(
      insertAppointment({
        studioId: buffered.studioId,
        clientId: buffered.clientId,
        startsAt: T11,
        endsAt: "2030-01-15T12:00:00Z",
      }),
    ).rejects.toMatchObject({ code: "HB001" });
  });

  it("a cancelled appointment does not block the slot", async () => {
    const other = await seedStudio("overlap-cancelled");
    const cancelled = await insertAppointment({
      studioId: other.studioId,
      clientId: other.clientId,
      startsAt: T10,
      endsAt: T11,
      status: "cancelled",
    });
    expect(cancelled.rowCount).toBe(1);
    const confirmed = await insertAppointment({
      studioId: other.studioId,
      clientId: other.clientId,
      startsAt: T10,
      endsAt: T11,
    });
    expect(confirmed.rowCount).toBe(1);
  });
});
