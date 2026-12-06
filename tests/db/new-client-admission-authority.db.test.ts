import { beforeAll, describe, expect, it } from "vitest";
import { E2E_SERVICE_ROLE_KEY, E2E_SUPABASE_URL } from "@/e2e/helpers/local-env";
import {
  adminQuery,
  asUser,
  seedStudio,
  type SeededStudio,
} from "@/tests/db/helpers/harness";

const REST = `${E2E_SUPABASE_URL}/rest/v1`;
const SERVICE_HEADERS = {
  apikey: E2E_SERVICE_ROLE_KEY,
  Authorization: `Bearer ${E2E_SERVICE_ROLE_KEY}`,
};

const ADMISSION_COLUMNS = [
  "new_client_admission_mode",
  "new_client_admission_mode_set_at",
  "new_client_admission_mode_set_by",
] as const;

type StoredAdmission = {
  mode: string;
  set_at: string | null;
  set_by: string | null;
};

async function readAdmission(studioId: string): Promise<StoredAdmission> {
  const { rows } = await adminQuery(
    `select new_client_admission_mode        as mode,
            new_client_admission_mode_set_at as set_at,
            new_client_admission_mode_set_by as set_by
       from public.studios
      where id = $1`,
    [studioId],
  );
  expect(rows).toHaveLength(1);
  return rows[0] as StoredAdmission;
}

describe("0204 new-client admission mode — one writer, DB-derived evidence", () => {
  let A: SeededStudio;
  let B: SeededStudio;

  beforeAll(async () => {
    A = await seedStudio("ncm-admission-a");
    B = await seedStudio("ncm-admission-b");
  });

  for (const column of ADMISSION_COLUMNS) {
    it(`refuses a direct owner PATCH of ${column}`, async () => {
      const before = await readAdmission(A.studioId);

      const value =
        column === "new_client_admission_mode"
          ? "'closed'"
          : column === "new_client_admission_mode_set_at"
            ? "now()"
            : `'${A.practitionerId}'::uuid`;

      await expect(
        asUser(A.userId, (query) =>
          query(
            `update public.studios set ${column} = ${value} where id = $1`,
            [A.studioId],
          ),
        ),
      ).rejects.toThrow(/exactly one writer/);

      expect(await readAdmission(A.studioId)).toEqual(before);
    });
  }

  it("refuses a FORGED combined patch that sets mode, set_at and set_by together", async () => {
    const before = await readAdmission(A.studioId);

    await expect(
      asUser(A.userId, (query) =>
        query(
          `update public.studios
              set new_client_admission_mode        = 'open',
                  new_client_admission_mode_set_at = now(),
                  new_client_admission_mode_set_by = $2
            where id = $1`,
          [A.studioId, A.practitionerId],
        ),
      ),
    ).rejects.toThrow(/exactly one writer/);

    expect(await readAdmission(A.studioId)).toEqual(before);
  });

  it("a studio-A permit cannot mutate studio B", async () => {
    const before = await readAdmission(B.studioId);

    await expect(
      asUser(B.userId, async (query) => {
        await query(
          "select set_config('hone.admission_mode_studio_id', $1, true)",
          [A.studioId],
        );
        return query(
          "update public.studios set new_client_admission_mode = 'closed' where id = $1",
          [B.studioId],
        );
      }),
    ).rejects.toThrow(/exactly one writer/);

    expect(await readAdmission(B.studioId)).toEqual(before);
  });

  it("leaves an ordinary studios UPDATE untouched", async () => {
    const renamed = `ncm guard passthrough ${A.studioId.slice(0, 8)}`;
    const before = await readAdmission(A.studioId);

    const result = await asUser(A.userId, (query) =>
      query("update public.studios set name = $2 where id = $1", [
        A.studioId,
        renamed,
      ]),
    );
    expect(result.rowCount).toBe(1);

    const { rows } = await adminQuery(
      "select name from public.studios where id = $1",
      [A.studioId],
    );
    expect(rows[0].name).toBe(renamed);
    expect(await readAdmission(A.studioId)).toEqual(before);
  });

  it("the owner command succeeds and records DB-derived actor and timestamp", async () => {
    const { rows: clock } = await adminQuery("select now() as before");
    const dbBefore = new Date(clock[0].before as string).getTime();

    const result = await asUser(A.userId, (query) =>
      query("select * from public.set_new_client_admission_mode($1, $2)", [
        A.studioId,
        "waitlist",
      ]),
    );

    expect(result.rows).toHaveLength(1);
    const returned = result.rows[0] as {
      outcome: string;
      mode: string;
      set_at: string;
    };
    expect(returned.outcome).toBe("ok");
    expect(returned.mode).toBe("waitlist");

    const stored = await readAdmission(A.studioId);
    expect(stored.mode).toBe("waitlist");

    expect(stored.set_by).toBe(A.practitionerId);
    const { rows: actor } = await adminQuery(
      `select studio_id, active, role
         from public.practitioners
        where id = $1`,
      [stored.set_by],
    );
    expect(actor).toHaveLength(1);
    expect(actor[0].studio_id).toBe(A.studioId);
    expect(actor[0].active).toBe(true);
    expect(actor[0].role).toBe("owner");

    expect(stored.set_at).not.toBeNull();
    const storedAt = new Date(stored.set_at as string).getTime();
    expect(new Date(returned.set_at).getTime()).toBe(storedAt);
    const { rows: after } = await adminQuery("select now() as now");
    expect(storedAt).toBeGreaterThanOrEqual(dbBefore);
    expect(storedAt).toBeLessThanOrEqual(
      new Date(after[0].now as string).getTime(),
    );
  });

  it("refuses a caller who is not an owner of the target studio", async () => {
    const before = await readAdmission(B.studioId);

    const result = await asUser(A.userId, (query) =>
      query("select * from public.set_new_client_admission_mode($1, $2)", [
        B.studioId,
        "closed",
      ]),
    );
    expect(result.rows[0].outcome).toBe("not_authorized");
    expect(result.rows[0].mode).toBeNull();

    expect(await readAdmission(B.studioId)).toEqual(before);
  });

  it("refuses an unknown mode without touching the row", async () => {
    const before = await readAdmission(A.studioId);

    const result = await asUser(A.userId, (query) =>
      query("select * from public.set_new_client_admission_mode($1, $2)", [
        A.studioId,
        "paused",
      ]),
    );
    expect(result.rows[0].outcome).toBe("invalid_mode");

    expect(await readAdmission(A.studioId)).toEqual(before);
  });

  it("0204 creates no second practitioners<->studios relationship", async () => {
    const { rows } = await adminQuery(
      `select conname
         from pg_constraint
        where contype = 'f'
          and (   (conrelid = 'public.studios'::regclass
                   and confrelid = 'public.practitioners'::regclass)
               or (conrelid = 'public.practitioners'::regclass
                   and confrelid = 'public.studios'::regclass))
        order by conname`,
    );
    expect(rows.map((r) => r.conname)).toEqual(["practitioners_studio_id_fkey"]);

    const { rows: col } = await adminQuery(
      `select data_type
         from information_schema.columns
        where table_schema = 'public'
          and table_name = 'studios'
          and column_name = 'new_client_admission_mode_set_by'`,
    );
    expect(col).toHaveLength(1);
    expect(col[0].data_type).toBe("uuid");
  });

  it("PostgREST still resolves the studio:studios(*) embed on practitioners", async () => {
    const response = await fetch(
      `${REST}/practitioners?select=*,studio:studios(*)&id=eq.${A.practitionerId}`,
      { headers: SERVICE_HEADERS },
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as Array<{
      id: string;
      studio: { id: string } | null;
    }>;
    expect(Array.isArray(body)).toBe(true);
    expect(body).toHaveLength(1);
    expect(body[0].studio?.id).toBe(A.studioId);
  });
});
