import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminQuery, asUser, closePool, seedStudio, type SeededStudio } from "./helpers/harness";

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
        where table_schema='public' and table_name='appointments' and column_name like 'sms_reminder_%_fallback_due_at' order by column_name`,
    );
    expect(cols.rows).toEqual([
      { column_name: "sms_reminder_24h_fallback_due_at", data_type: "timestamp with time zone", is_nullable: "YES", column_default: null },
      { column_name: "sms_reminder_2h_fallback_due_at", data_type: "timestamp with time zone", is_nullable: "YES", column_default: null },
    ]);
  });
});
