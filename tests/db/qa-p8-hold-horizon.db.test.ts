import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { adminQuery, adminTx, closePool } from "./helpers/harness";
import { dropSynthStudio, seedSynthStudioA, type SynthStudio } from "./helpers/synth-fleet";
import { horizonRangeInStudioTz } from "@/lib/booking/horizon";

let S: SynthStudio;
let serviceId: string;
let otherClient: string;
const hash64 = () => (randomUUID() + randomUUID()).replace(/-/g, "");

function localDayAt10(daysAhead: number): string {
  const d = new Date();
  d.setUTCHours(10, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() + daysAhead);
  return d.toISOString();
}

beforeEach(async () => {
  S = await seedSynthStudioA();
  await adminQuery(
    `update public.studios set timezone='UTC', buffer_minutes=0, public_booking_horizon_months=12, booking_steps_v6_enabled=true where id=$1`,
    [S.studioId],
  );
  await adminTx(async (q) => {
    await q("select set_config('hone.admission_mode_studio_id', $1, true)", [S.studioId]);
    await q(`update public.studios set new_client_admission_mode='open', new_client_admission_mode_set_at=now() where id=$1`, [S.studioId]);
  });
  serviceId = (await adminQuery(
    `insert into public.services (id, studio_id, name, default_duration_minutes, price_cents, active) values ($1,$2,'Synthetic consult',60,0,true) returning id`,
    [randomUUID(), S.studioId],
  )).rows[0].id as string;
  await adminQuery(
    `insert into public.studio_availability_default (id, studio_id, practitioner_id, day_of_week, is_open, open_time, close_time)
     select gen_random_uuid(), $1, null, g, true, '08:00', '18:00' from generate_series(0,6) g`,
    [S.studioId],
  );
  otherClient = (await adminQuery(
    `insert into public.clients (studio_id, name, email) values ($1,'Synthetic Other',$2) returning id`,
    [S.studioId, `other-${randomUUID().slice(0, 8)}@example.test`],
  )).rows[0].id as string;
});

afterEach(async () => {
  if (S) await dropSynthStudio(S);
});
afterAll(closePool);

describe("QA-P8-01 booking hold horizon matches the dates the booking page offers", () => {
  it("a date inside the offered range can be held, as the booking command itself accepts it", async () => {
    const offered = horizonRangeInStudioTz("UTC", 12);
    const lastOffered = new Date(offered.maxDateStr + "T10:00:00.000Z");
    const daysAhead = Math.round((lastOffered.getTime() - new Date(localDayAt10(0)).getTime()) / 86_400_000);
    const start = localDayAt10(daysAhead - 2);
    expect(start.slice(0, 10) <= offered.maxDateStr, "the page offers this date").toBe(true);

    const direct = await adminQuery(
      `select result from public.create_public_appointment_v2($1,$2,$3,$4::timestamptz,$5,null,null,null)`,
      [S.studioId, otherClient, serviceId, start, hash64()],
    );
    expect(direct.rows[0].result, "the booking command accepts the date").toBe("created");

    const held = await adminQuery(
      `select result from public.create_public_booking_hold($1,$2,$3,$4::timestamptz,null)`,
      [S.studioId, S.clientId, serviceId, localDayAt10(daysAhead - 2).replace("T10:", "T12:")],
    );
    expect(held.rows[0].result, "the hold command must accept the same offered date").toBe("created");
  });

  it("still refuses a date past the offered range", async () => {
    const offered = horizonRangeInStudioTz("UTC", 12);
    const past = new Date(offered.maxDateStr + "T10:00:00.000Z");
    past.setUTCDate(past.getUTCDate() + 1);
    const held = await adminQuery(
      `select result from public.create_public_booking_hold($1,$2,$3,$4::timestamptz,null)`,
      [S.studioId, S.clientId, serviceId, past.toISOString()],
    );
    expect(held.rows[0].result).toBe("outside_horizon");
  });
});
