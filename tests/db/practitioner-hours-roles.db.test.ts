import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminQuery, asUser, closePool, seedMember, seedStudio, type SeededStudio } from "./helpers/harness";

let studio: SeededStudio;
let member: { userId: string; practitionerId: string };
const desk = randomUUID();

beforeAll(async () => {
  studio = await seedStudio("hours-roles");
  member = await seedMember(studio, "hours-roles-member");
  await adminQuery("insert into auth.users (id,email) values ($1,$2)", [desk, `${desk}@harness.local`]);
  await adminQuery(
    "insert into public.studio_receptionists (studio_id,user_id,display_name,active) values ($1,$2,'Front desk',true)",
    [studio.studioId, desk],
  );
});
afterAll(closePool);

const attempt = (userId: string, sql: string, args: unknown[]) =>
  asUser(userId, (q) => q(sql, args)).then((r) => r.rowCount, (e: { code?: string }) => e.code);

describe("only the owner's own commands change individual hours", () => {
  it.each([["a practitioner", () => member.userId], ["a receptionist", () => desk]])(
    "%s signed in directly to the database cannot turn the switch on or write anyone's hours",
    async (_role, userId) => {
      const flip = await attempt(userId(), "update public.studios set practitioner_hours_enabled = true where id = $1", [studio.studioId]);
      expect([0, "42501"]).toContain(flip);
      for (const scope of [member.practitionerId, studio.practitionerId, null]) {
        expect(await attempt(
          userId(),
          `insert into public.studio_availability_default (studio_id, practitioner_id, day_of_week, is_open, open_time, close_time)
           values ($1,$2,1,true,'06:00','07:00')`,
          [studio.studioId, scope],
        )).toMatch(/^(42501|23514)$/);
      }
      const state = await adminQuery(
        `select s.practitioner_hours_enabled as on,
                (select count(*)::int from public.studio_availability_default d where d.studio_id = s.id and d.open_time = '06:00') as written
           from public.studios s where s.id = $1`,
        [studio.studioId],
      );
      expect(state.rows[0]).toEqual({ on: false, written: 0 });
    },
  );
  it("a receptionist is no schedule editor for any scope", async () => {
    for (const scope of [member.practitionerId, null]) {
      const r = await adminQuery("select public.schedule_editor_allowed($1,$2,$3) r", [studio.studioId, desk, scope]);
      expect(r.rows[0].r).toBe("not_authorized");
    }
  });
});
