import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { adminQuery, asRole, asUser, closePool } from "./helpers/harness";
import { dropSynthStudio, seedSynthStudioB, type SynthStudio } from "./helpers/synth-fleet";

let S: SynthStudio;
let key: string;
beforeEach(async () => {
  S = await seedSynthStudioB();
  key = `text-fixed-test:${randomUUID()}`;
  await adminQuery(
    `insert into public.practitioner_notifications (studio_id, practitioner_id, event_type, title, body, href, dedupe_key)
     values ($1, null, 'new_booking', 'Synthetic', 'A synthetic notification.', '/calendar', $2)`,
    [S.studioId, key],
  );
});
afterEach(async () => {
  if (S) await dropSynthStudio(S);
});
afterAll(closePool);

const row = async () => (await adminQuery(`select * from public.practitioner_notifications where dedupe_key = $1`, [key])).rows[0];
const REFUSED = { code: "42501" };

describe("0710: direct rights on the notification table", () => {
  it("owner and practitioner mark a notification read, as the bell does", async () => {
    for (const p of S.practitioners) {
      await adminQuery(`update public.practitioner_notifications set read_at = null where dedupe_key = $1`, [key]);
      const { rows } = await asUser(p.userId, (q) =>
        q(`update public.practitioner_notifications set read_at = now() where studio_id = $1 and dedupe_key = $2 and read_at is null returning id`, [S.studioId, key]));
      expect(rows, p.role).toHaveLength(1);
      expect((await row()).read_at, p.role).not.toBeNull();
    }
  });
  it.each(["title", "body", "href", "event_type", "dedupe_key"])("%s is written by the server only", async (column) => {
    const before = await row();
    for (const p of S.practitioners) {
      for (const set of [`${column} = 'changed'`, `read_at = now(), ${column} = 'changed'`]) {
        await expect(asUser(p.userId, (q) => q(`update public.practitioner_notifications set ${set} where dedupe_key = $1`, [key])), `${p.role} ${set}`).rejects.toMatchObject(REFUSED);
      }
    }
    expect(await row()).toEqual(before);
  });
  it.each([
    ["insert", "insert into public.practitioner_notifications (studio_id, event_type, title) select studio_id, event_type, title from public.practitioner_notifications"],
    ["delete", "delete from public.practitioner_notifications"],
    ["truncate", "truncate public.practitioner_notifications"],
  ])("%s is done by the server only", async (_name, sql) => {
    await expect(asUser(S.practitioners[0].userId, (q) => q(sql))).rejects.toMatchObject(REFUSED);
    await expect(asRole("anon", (q) => q(sql))).rejects.toMatchObject(REFUSED);
    expect(await row()).toBeDefined();
  });
  it("only a signed-in person reads the table", async () => {
    await expect(asRole("anon", (q) => q("select id from public.practitioner_notifications"))).rejects.toMatchObject(REFUSED);
  });
});
