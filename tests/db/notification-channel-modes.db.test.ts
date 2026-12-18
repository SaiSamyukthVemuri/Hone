import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { adminQuery, asRole, asUser, closePool, seedStudio, type SeededStudio } from "./helpers/harness";

let studio: SeededStudio;

const row = async () =>
  (
    await adminQuery(
      `select send_confirmation_emails, send_confirmation_sms, confirmation_email_fallback,
              send_24h_reminders, send_24h_sms_reminders, reminder_24h_email_fallback,
              send_2h_reminders, send_2h_sms_reminders, reminder_2h_email_fallback
         from public.studios where id=$1`,
      [studio.studioId],
    )
  ).rows[0];
const ownerUpdate = (set: string) => asUser(studio.userId, (q) => q(`update public.studios set ${set} where id=$1`, [studio.studioId]));

beforeAll(async () => {
  studio = await seedStudio("channel-modes");
});
afterAll(async () => {
  if (studio) await adminQuery(`delete from public.studios where id=$1`, [studio.studioId]);
  await closePool();
});

describe("0512 notification channel modes", () => {
  it("leaves a new studio exactly as before: email on, texts off, no fallback", async () => {
    expect(await row()).toEqual({
      send_confirmation_emails: true,
      send_confirmation_sms: false,
      confirmation_email_fallback: false,
      send_24h_reminders: true,
      send_24h_sms_reminders: false,
      reminder_24h_email_fallback: false,
      send_2h_reminders: true,
      send_2h_sms_reminders: false,
      reminder_2h_email_fallback: false,
    });
  });

  it("refuses a fallback unless both of its channels are on", async () => {
    for (const set of ["confirmation_email_fallback = true", "reminder_24h_email_fallback = true", "reminder_2h_email_fallback = true"]) {
      await expect(ownerUpdate(set)).rejects.toMatchObject({ code: "23514" });
    }
  });

  it("lets the owner choose text with email fallback in one write", async () => {
    await ownerUpdate("send_2h_reminders = true, send_2h_sms_reminders = true, reminder_2h_email_fallback = true");
    expect((await row()).reminder_2h_email_fallback).toBe(true);
  });

  it("refuses turning a channel off while its fallback is on, and accepts it when the same write clears the fallback", async () => {
    await expect(ownerUpdate("send_2h_sms_reminders = false")).rejects.toMatchObject({ code: "23514" });
    await expect(ownerUpdate("send_2h_reminders = false")).rejects.toMatchObject({ code: "23514" });
    await ownerUpdate("send_2h_sms_reminders = false, reminder_2h_email_fallback = false");
    const r = await row();
    expect([r.send_2h_reminders, r.send_2h_sms_reminders, r.reminder_2h_email_fallback]).toEqual([true, false, false]);
  });

  it("adds empty fallback stamps to appointments", async () => {
    const cols = await adminQuery(
      `select column_name, data_type, is_nullable, column_default from information_schema.columns
        where table_schema='public' and table_name='appointments' and column_name like 'sms_reminder_%_fallback_%' order by column_name`,
    );
    expect(cols.rows).toEqual([
      { column_name: "sms_reminder_24h_fallback_due_at", data_type: "timestamp with time zone", is_nullable: "YES", column_default: null },
      { column_name: "sms_reminder_24h_fallback_starts_at", data_type: "timestamp with time zone", is_nullable: "YES", column_default: null },
      { column_name: "sms_reminder_2h_fallback_due_at", data_type: "timestamp with time zone", is_nullable: "YES", column_default: null },
      { column_name: "sms_reminder_2h_fallback_starts_at", data_type: "timestamp with time zone", is_nullable: "YES", column_default: null },
    ]);
  });

  describe("mark_reminder_email_fallback_due", () => {
    let slot = 0;
    const seedAppointment = async (status = "confirmed") => {
      const id = randomUUID();
      slot += 2;
      await adminQuery(
        `insert into public.appointments (id, studio_id, practitioner_id, client_id, starts_at, ends_at, duration_minutes, status, cancellation_token_hash)
         values ($1,$2,$3,$4, now() + make_interval(days => 1, hours => $6), now() + make_interval(days => 1, hours => $6 + 1), 60, $5, encode(sha256(gen_random_uuid()::text::bytea), 'hex'))`,
        [id, studio.studioId, studio.practitionerId, studio.clientId, status, slot],
      );
      return id;
    };
    const startOf = async (id: string): Promise<string> =>
      (await adminQuery(`select starts_at::text as s from public.appointments where id=$1`, [id])).rows[0].s;
    const mark = async (id: string, kind: string, startsAt?: string) => {
      const at = startsAt ?? (await startOf(id));
      return asRole("service_role", (q) => q(`select public.mark_reminder_email_fallback_due($1,$2,$3) as marked`, [id, kind, at])).then((r) => r.rows[0].marked);
    };
    const markTwiceThenRead = async (id: string, kinds: string[]) => {
      const at = await startOf(id);
      return asRole("service_role", async (q) => {
        const marked: boolean[] = [];
        const stamps: Array<{ d24: string | null; d2: string | null }> = [];
        for (const k of kinds) {
          marked.push((await q(`select public.mark_reminder_email_fallback_due($1,$2,$3) as marked`, [id, k, at])).rows[0].marked);
          stamps.push((await q(`select sms_reminder_24h_fallback_due_at::text as d24, sms_reminder_2h_fallback_due_at::text as d2 from public.appointments where id=$1`, [id])).rows[0]);
        }
        return { marked, stamps };
      });
    };
    const due = async (id: string) =>
      (await adminQuery(`select sms_reminder_24h_fallback_due_at as d24, sms_reminder_2h_fallback_due_at as d2 from public.appointments where id=$1`, [id])).rows[0];

    it("is callable by the service role only", async () => {
      const id = await seedAppointment();
      await expect(asRole("anon", (q) => q(`select public.mark_reminder_email_fallback_due($1,'24h',now())`, [id]))).rejects.toMatchObject({ code: "42501" });
      await expect(asUser(studio.userId, (q) => q(`select public.mark_reminder_email_fallback_due($1,'24h',now())`, [id]))).rejects.toMatchObject({ code: "42501" });
    });

    it("stamps nothing while the studio has not chosen the fallback", async () => {
      const id = await seedAppointment();
      expect(await mark(id, "24h")).toBe(false);
      expect(await due(id)).toEqual({ d24: null, d2: null });
    });

    it("stamps once, only the asked timing, only for a confirmed appointment", async () => {
      await adminQuery(
        `update public.studios set send_24h_reminders = true, send_24h_sms_reminders = true, reminder_24h_email_fallback = true where id=$1`,
        [studio.studioId],
      );
      const id = await seedAppointment();
      const { marked, stamps } = await markTwiceThenRead(id, ["24h", "24h", "2h", "1h"]);
      expect(marked).toEqual([true, false, false, false]);
      expect(stamps[0]!.d24).not.toBeNull();
      expect(stamps[0]!.d2).toBeNull();
      expect(stamps[3]).toEqual(stamps[0]);
      const cancelled = await seedAppointment("cancelled");
      expect(await mark(cancelled, "24h")).toBe(false);
      await adminQuery(`update public.studios set reminder_24h_email_fallback = false where id=$1`, [studio.studioId]);
    });

    it("records the start it stamped for, stamps again after a move, and once more after a move back", async () => {
      await adminQuery(
        `update public.studios set send_24h_reminders = true, send_24h_sms_reminders = true, reminder_24h_email_fallback = true where id=$1`,
        [studio.studioId],
      );
      const id = await seedAppointment();
      const markAsOwner = async () =>
        (await adminQuery(`select public.mark_reminder_email_fallback_due($1,'24h',$2) as marked`, [id, await startOf(id)])).rows[0].marked;
      const stampedFor = async () =>
        (await adminQuery(
          `select sms_reminder_24h_fallback_starts_at = starts_at as current, sms_reminder_24h_fallback_starts_at::text as for_start from public.appointments where id=$1`,
          [id],
        )).rows[0];
      const shift = (days: number) =>
        adminQuery(
          `update public.appointments set starts_at = starts_at + make_interval(days => $2), ends_at = ends_at + make_interval(days => $2) where id=$1`,
          [id, days],
        );
      expect(await markAsOwner()).toBe(true);
      const original = await stampedFor();
      expect(original.current).toBe(true);
      expect(await markAsOwner()).toBe(false);
      await shift(3);
      expect((await stampedFor()).current).toBe(false);
      expect(await markAsOwner()).toBe(true);
      expect((await stampedFor()).current).toBe(true);
      await shift(-3);
      expect(await stampedFor()).toEqual({ current: false, for_start: expect.any(String) });
      expect(await markAsOwner()).toBe(true);
      expect(await stampedFor()).toEqual({ current: true, for_start: original.for_start });
      expect(await markAsOwner()).toBe(false);
      await adminQuery(`update public.studios set reminder_24h_email_fallback = false where id=$1`, [studio.studioId]);
    });

    it("stamps nothing when the appointment moved after the caller evaluated it, for either timing", async () => {
      await adminQuery(
        `update public.studios set send_24h_reminders = true, send_24h_sms_reminders = true, reminder_24h_email_fallback = true,
                send_2h_reminders = true, send_2h_sms_reminders = true, reminder_2h_email_fallback = true where id=$1`,
        [studio.studioId],
      );
      const id = await seedAppointment();
      const evaluated = await startOf(id);
      await adminQuery(
        `update public.appointments set starts_at = starts_at + interval '3 days', ends_at = ends_at + interval '3 days' where id=$1`,
        [id],
      );
      expect(await mark(id, "24h", evaluated)).toBe(false);
      expect(await mark(id, "2h", evaluated)).toBe(false);
      expect(await due(id)).toEqual({ d24: null, d2: null });
      expect(await mark(id, "24h")).toBe(true);
      expect(await mark(id, "2h")).toBe(true);
      await adminQuery(
        `update public.studios set reminder_24h_email_fallback = false, reminder_2h_email_fallback = false where id=$1`,
        [studio.studioId],
      );
    });
  });
});
