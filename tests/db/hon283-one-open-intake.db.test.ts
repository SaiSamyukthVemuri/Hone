import { afterAll, describe, expect, it } from "vitest";
import { adminQuery, closePool, seedStudio, type SeededStudio } from "./helpers/harness";

afterAll(async () => {
  await closePool();
});

type Attempt = { id: string } | { code: string };

const openIntake = async (s: SeededStudio): Promise<Attempt> => {
  try {
    const r = await adminQuery(
      `insert into public.client_intake_forms (studio_id, client_id) values ($1, $2) returning id`,
      [s.studioId, s.clientId],
    );
    return { id: r.rows[0].id as string };
  } catch (error) {
    return { code: (error as { code?: string }).code ?? "unknown" };
  }
};

const openRows = async (s: SeededStudio) =>
  (await adminQuery(
    `select id from public.client_intake_forms where studio_id = $1 and client_id = $2 and status = 'in_progress' and deleted_at is null`,
    [s.studioId, s.clientId],
  )).rows.map((r) => r.id as string);

describe("HON-283: one open intake per client", () => {
  it("eight simultaneous creations leave exactly one open intake; every loser is refused with 23505 and reads the winner's row", async () => {
    const s = await seedStudio("hon283-race");
    const attempts = await Promise.all(Array.from({ length: 8 }, () => openIntake(s)));
    const winners = attempts.filter((a): a is { id: string } => "id" in a);
    const losers = attempts.filter((a): a is { code: string } => "code" in a);
    expect(winners).toHaveLength(1);
    expect(losers.map((l) => l.code)).toEqual(Array(7).fill("23505"));
    expect(await openRows(s)).toEqual([winners[0]!.id]);
  });

  it("keeps history: submitted, reviewed and deleted intakes sit beside the one open intake, and a later intake opens after a submission", async () => {
    const s = await seedStudio("hon283-history");
    await adminQuery(
      `insert into public.client_intake_forms (studio_id, client_id, status, submitted_at) values ($1, $2, 'submitted', now())`,
      [s.studioId, s.clientId],
    );
    await adminQuery(
      `insert into public.client_intake_forms (studio_id, client_id, status, submitted_at, reviewed_at, reviewed_by) values ($1, $2, 'reviewed', now(), now(), $3)`,
      [s.studioId, s.clientId, s.practitionerId],
    );
    await adminQuery(
      `insert into public.client_intake_forms (studio_id, client_id, deleted_at) values ($1, $2, now())`,
      [s.studioId, s.clientId],
    );
    const first = await openIntake(s);
    expect("id" in first).toBe(true);
    expect(await openIntake(s)).toEqual({ code: "23505" });
    await adminQuery(`update public.client_intake_forms set status = 'submitted', submitted_at = now() where id = $1`, [(first as { id: string }).id]);
    const later = await openIntake(s);
    expect("id" in later).toBe(true);
    const all = await adminQuery(`select count(*)::int as n from public.client_intake_forms where studio_id = $1 and client_id = $2`, [s.studioId, s.clientId]);
    expect(all.rows[0].n).toBe(5);
  });

  it("does not couple clients or studios", async () => {
    const a = await seedStudio("hon283-a");
    const b = await seedStudio("hon283-b");
    const [ra, rb] = await Promise.all([openIntake(a), openIntake(b)]);
    expect("id" in ra && "id" in rb).toBe(true);
  });
});
