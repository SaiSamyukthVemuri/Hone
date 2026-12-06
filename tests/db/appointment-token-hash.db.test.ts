import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import {
  adminQuery,
  closePool,
  seedStudio,
  type SeededStudio,
} from "./helpers/harness";
import {
  generateAppointmentToken,
  hashAppointmentToken,
} from "@/lib/booking/appointment-token";

let s: SeededStudio;

beforeAll(async () => {
  s = await seedStudio("appt-token-hash");
  await adminQuery(`update public.studios set buffer_minutes = 0 where id = $1`, [
    s.studioId,
  ]);
});

afterAll(async () => {
  await closePool();
});

let slotDay = 0;
function nextSlot(): { start: string; end: string } {
  slotDay += 1;
  const day = String(slotDay).padStart(2, "0");
  return {
    start: `2031-03-${day}T10:00:00Z`,
    end: `2031-03-${day}T11:00:00Z`,
  };
}

function insertHashOnly(token: string) {
  const id = randomUUID();
  const { start, end } = nextSlot();
  return adminQuery(
    `insert into public.appointments
       (id, studio_id, client_id, starts_at, ends_at, duration_minutes,
        buffer_minutes_snapshot, blocked_ends_at, status,
        cancellation_token_hash)
     values ($1, $2, $3, $4, $5, 60, 0, $5, 'confirmed', $6)
     returning id`,
    [id, s.studioId, s.clientId, start, end, hashAppointmentToken(token)],
  ).then((r) => r.rows[0].id as string);
}

describe("appointment token hash-at-rest (migration 0090 + 0091 raw drop)", () => {
  it("TS hash and SQL digest agree (lookup matches storage)", async () => {
    const raw = generateAppointmentToken();
    const tsHash = hashAppointmentToken(raw);
    expect(tsHash).toBe(createHash("sha256").update(raw, "utf8").digest("hex"));
    expect(tsHash).toMatch(/^[a-f0-9]{64}$/);
    const r = await adminQuery(
      `select encode(extensions.digest($1, 'sha256'), 'hex') as h`,
      [raw],
    );
    expect(r.rows[0].h).toBe(tsHash);
  });

  it("the raw cancellation_token column no longer exists (0091 drop)", async () => {
    const { start, end } = nextSlot();
    await expect(
      adminQuery(
        `insert into public.appointments
           (id, studio_id, client_id, starts_at, ends_at, duration_minutes,
            buffer_minutes_snapshot, blocked_ends_at, status, cancellation_token)
         values ($1, $2, $3, $4, $5, 60, 0, $5, 'confirmed', 'some-raw-token')`,
        [randomUUID(), s.studioId, s.clientId, start, end],
      ),
    ).rejects.toMatchObject({ code: "42703" });
  });

  it("stores hash-only rows (no raw token at rest)", async () => {
    const raw = generateAppointmentToken();
    const id = await insertHashOnly(raw);
    const r = await adminQuery(
      `select cancellation_token_hash from public.appointments where id = $1`,
      [id],
    );
    expect(r.rows[0].cancellation_token_hash).toBe(hashAppointmentToken(raw));
  });

  it("rejects a malformed hash (format CHECK)", async () => {
    const { start, end } = nextSlot();
    await expect(
      adminQuery(
        `insert into public.appointments
           (id, studio_id, client_id, starts_at, ends_at, duration_minutes,
            buffer_minutes_snapshot, blocked_ends_at, status,
            cancellation_token_hash)
         values ($1, $2, $3, $4, $5, 60, 0, $5, 'confirmed', 'not-a-hash')`,
        [randomUUID(), s.studioId, s.clientId, start, end],
      ),
    ).rejects.toMatchObject({ code: "23514" });
  });

  it("enforces the partial unique on the hash", async () => {
    const raw = generateAppointmentToken();
    await insertHashOnly(raw);
    await expect(insertHashOnly(raw)).rejects.toMatchObject({ code: "23505" });
  });

  it("cancel RPC matches by hash and rejects an unknown token", async () => {
    const raw = generateAppointmentToken();
    const id = await insertHashOnly(raw);

    const wrong = await adminQuery(
      `select result from public.public_cancel_appointment_with_token($1,$2,$3,$4,$5)`,
      [hashAppointmentToken(generateAppointmentToken()), null, null, null, false],
    );
    expect(wrong.rows[0].result).toBe("invalid_token");

    const ok = await adminQuery(
      `select result, appointment_id from public.public_cancel_appointment_with_token($1,$2,$3,$4,$5)`,
      [hashAppointmentToken(raw), null, null, null, false],
    );
    expect(ok.rows[0].result).toBe("cancelled");
    expect(ok.rows[0].appointment_id).toBe(id);

    const after = await adminQuery(
      `select status from public.appointments where id = $1`,
      [id],
    );
    expect(after.rows[0].status).toBe("cancelled");
  });

  it("cancel RPC rejects a RAW token (0091: deploy-window tolerance removed)", async () => {
    const raw = generateAppointmentToken();
    await insertHashOnly(raw);
    const res = await adminQuery(
      `select result from public.public_cancel_appointment_with_token($1,$2,$3,$4,$5)`,
      [raw, null, null, null, false],
    );
    expect(res.rows[0].result).toBe("invalid_token");
  });

});
