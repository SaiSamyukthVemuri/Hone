// 0636: the refused texts of a studio that Hone closed never take the place of another studio's. Synthetic studios only.
import { randomUUID } from "node:crypto";
import { afterAll, expect, it } from "vitest";
import { adminQuery, adminTx, asRole, closePool, seedStudio, type SeededStudio } from "./helpers/harness";

const made: string[] = [];
afterAll(async () => { for (const id of made) await adminQuery("delete from public.studios where id = $1", [id]); await closePool(); });

const studio = async (name: string) => {
  const s = await seedStudio(name);
  made.push(s.studioId);
  await adminQuery("update public.studios set send_confirmation_emails = true, send_confirmation_sms = true, confirmation_email_fallback = true, send_24h_reminders = true, send_24h_sms_reminders = true, reminder_24h_email_fallback = true where id = $1", [s.studioId]);
  return s;
};
async function refused(s: SeededStudio, minutes: number, purpose = "appointment_confirmation") {
  const id = randomUUID();
  await adminQuery(`insert into public.appointments (id, studio_id, practitioner_id, client_id, starts_at, ends_at, duration_minutes, status, cancellation_token_hash)
    values ($1,$2,$3,$4, now() + make_interval(mins => $5), now() + make_interval(mins => $5 + 5), 5, 'confirmed', encode(sha256(gen_random_uuid()::text::bytea), 'hex'))`, [id, s.studioId, s.practitionerId, s.clientId, minutes]);
  if (purpose === "appointment_reminder_24h") await adminQuery("update public.appointments set sms_reminder_24h_send_attempts = 1 where id = $1", [id]);
  const message = (await adminQuery("select public.begin_appointment_sms_message($1,$2,$3) as id", [s.studioId, id, purpose])).rows[0].id;
  await adminQuery("select public.settle_sms_message($1,'refused',null,21614,null)", [message]);
  return id;
}
const take = async (limit: number) => (await adminQuery("select appointment_id from public.take_refused_text_fallbacks($1)", [limit])).rows.map((r) => r.appointment_id as string);
const due = async (id: string) => (await adminQuery("select sms_reminder_24h_fallback_due_at is not null as due from public.appointments where id = $1", [id])).rows[0].due;
const server = async (sql: string, p: unknown[]) => (await adminTx(async (q) => { await q("set local role service_role"); return q("select " + sql + " as r", p); })).rows[0].r;

it("a closed studio with a full answer of earlier visits does not stop an open studio, and its own come back after it reopens", async () => {
  const closing = await studio("refused-closed"), open = await studio("refused-open");
  const earlier: string[] = [];
  for (let i = 0; i < 3; i += 1) earlier.push(await refused(closing, 120 + i * 60));
  const reminder = await refused(closing, 300, "appointment_reminder_24h");
  const later = await refused(open, 360);
  expect(await take(3)).toEqual(earlier);

  const operator = randomUUID();
  const closure = await server("public.close_studio_access($1,'suspended','none','Test reason',$2,'operator@example.test')", [closing.studioId, operator]);
  expect(closure.status).toBe("closed");
  expect(await take(3)).toEqual([later]);
  expect(await due(reminder)).toBe(false);

  expect(await server("public.reopen_studio_access($1,'Settled',$2,'operator@example.test')", [closure.closure, operator])).toBe("reopened");
  expect(await take(3)).toEqual(earlier);
  expect(await take(5)).toEqual([...earlier, later]);
  expect(await due(reminder)).toBe(true);
});

it("only the reminder job can call it", async () => {
  expect((await asRole("service_role", (q) => q("select * from public.take_refused_text_fallbacks(0)"))).rows).toEqual([]);
  await expect(asRole("anon", (q) => q("select * from public.take_refused_text_fallbacks(1)"))).rejects.toMatchObject({ code: "42501" });
});
