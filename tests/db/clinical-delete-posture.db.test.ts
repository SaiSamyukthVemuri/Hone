import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  adminQuery,
  closePool,
  seedSession,
  seedStudio,
  userQuery,
  type SeededStudio,
} from "./helpers/harness";
import { randomUUID } from "node:crypto";

let s: SeededStudio;
let sessionId: string;
let blockId: string;

beforeAll(async () => {
  s = await seedStudio("delete-posture");
  const seeded = await seedSession(s);
  sessionId = seeded.sessionId;
  blockId = seeded.blockId;
});

afterAll(async () => {
  await closePool();
});

type BlockedCase = {
  table: string;
  seed: () => Promise<string>;
};

const blockedCases: BlockedCase[] = [
  {
    table: "clients",
    seed: async () => s.clientId,
  },
  {
    table: "sessions",
    seed: async () => sessionId,
  },
  {
    table: "session_blocks",
    seed: async () => blockId,
  },
  {
    table: "photos",
    seed: async () => {
      const id = randomUUID();
      await adminQuery(
        `insert into public.photos (id, studio_id, client_id, storage_path)
         values ($1, $2, $3, $4)`,
        [id, s.studioId, s.clientId, `harness/${id}.jpg`],
      );
      return id;
    },
  },
  {
    table: "probe_lots",
    seed: async () => {
      const id = randomUUID();
      await adminQuery(
        `insert into public.probe_lots (id, studio_id, probe_size)
         values ($1, $2, 'F3')`,
        [id, s.studioId],
      );
      return id;
    },
  },
  {
    table: "client_intake_forms",
    seed: async () => {
      const id = randomUUID();
      await adminQuery(
        `insert into public.client_intake_forms (id, studio_id, client_id)
         values ($1, $2, $3)`,
        [id, s.studioId, s.clientId],
      );
      return id;
    },
  },
  {
    table: "client_tags",
    seed: async () => {
      const id = randomUUID();
      await adminQuery(
        `insert into public.client_tags (id, studio_id, client_id, label)
         values ($1, $2, $3, 'harness-tag')`,
        [id, s.studioId, s.clientId],
      );
      return id;
    },
  },
  {
    table: "treatment_goals",
    seed: async () => {
      const id = randomUUID();
      await adminQuery(
        `insert into public.treatment_goals
           (id, studio_id, client_id, estimated_total_minutes)
         values ($1, $2, $3, 120)`,
        [id, s.studioId, s.clientId],
      );
      return id;
    },
  },
  {
    table: "client_personal_notes",
    seed: async () => {
      const id = randomUUID();
      await adminQuery(
        `insert into public.client_personal_notes (id, studio_id, client_id)
         values ($1, $2, $3)`,
        [id, s.studioId, s.clientId],
      );
      return id;
    },
  },
];

async function seedElectrolysisPass(): Promise<string> {
  const id = randomUUID();
  await adminQuery(
    `insert into public.electrolysis_entries (id, session_id, area)
     values ($1, $2, 'chin')`,
    [id, sessionId],
  );
  return id;
}
async function seedLaserPass(): Promise<string> {
  const laserSessionId = randomUUID();
  await adminQuery(
    `insert into public.sessions (id, studio_id, client_id, practitioner_id, modality)
     values ($1, $2, $3, $4, 'laser')`,
    [laserSessionId, s.studioId, s.clientId, s.practitionerId],
  );
  const id = randomUUID();
  await adminQuery(
    `insert into public.laser_entries (id, session_id, zone)
     values ($1, $2, 'upper lip')`,
    [id, laserSessionId],
  );
  return id;
}

describe("D: members cannot DELETE from protected clinical tables", () => {
  for (const c of blockedCases) {
    it(`${c.table}: DELETE is blocked and the row survives`, async () => {
      const id = await c.seed();
      let rowCount: number | null = null;
      let code: string | undefined;
      try {
        const attempt = await userQuery(
          s.userId,
          `delete from public.${c.table} where id = $1`,
          [id],
        );
        rowCount = attempt.rowCount;
      } catch (e) {
        code = (e as { code?: string }).code;
      }
      const blocked = code === "42501" || rowCount === 0;
      expect(blocked, `${c.table} DELETE must be refused (code=${code}, rows=${rowCount})`).toBe(true);
      const survives = await adminQuery(
        `select id from public.${c.table} where id = $1`,
        [id],
      );
      expect(survives.rowCount).toBe(1);
    });
  }
});

describe("D: treatment passes are hard-delete-blocked + soft-delete-only after 0115", () => {
  it("member same-studio hard DELETE on electrolysis_entries is denied; row survives", async () => {
    const id = await seedElectrolysisPass();
    await expect(
      userQuery(
        s.userId,
        `delete from public.electrolysis_entries where id = $1`,
        [id],
      ),
    ).rejects.toThrow();
    const survives = await adminQuery(
      `select id from public.electrolysis_entries where id = $1`,
      [id],
    );
    expect(survives.rowCount).toBe(1);
  });

  it("member same-studio hard DELETE on laser_entries is denied; row survives", async () => {
    const id = await seedLaserPass();
    await expect(
      userQuery(s.userId, `delete from public.laser_entries where id = $1`, [id]),
    ).rejects.toThrow();
    const survives = await adminQuery(
      `select id from public.laser_entries where id = $1`,
      [id],
    );
    expect(survives.rowCount).toBe(1);
  });

  it("member TRUNCATE on electrolysis_entries is denied (revoked by 0115)", async () => {
    await expect(
      userQuery(s.userId, `truncate table public.electrolysis_entries`),
    ).rejects.toThrow();
  });

  it("member CAN still soft-delete a pass via UPDATE (Remove pass path intact)", async () => {
    const id = await seedElectrolysisPass();
    let directCode: string | undefined;
    try {
      await userQuery(
        s.userId,
        `update public.electrolysis_entries
           set deleted_at = now(), deleted_by = $2, delete_reason = 'test'
         where id = $1 and deleted_at is null`,
        [id, s.practitionerId]);
    } catch (e) { directCode = (e as { code?: string }).code; }
    expect(directCode).toBe("42501");

    const upd = await adminQuery(
      `update public.electrolysis_entries
         set deleted_at = now(), deleted_by = $2, delete_reason = 'test'
       where id = $1 and deleted_at is null`,
      [id, s.practitionerId],
    );
    expect(upd.rowCount).toBe(1);
    const again = await adminQuery(
      `update public.electrolysis_entries
         set deleted_at = now()
       where id = $1 and deleted_at is null`,
      [id],
    );
    expect(again.rowCount).toBe(0);
    const survives = await adminQuery(
      `select deleted_at from public.electrolysis_entries where id = $1`,
      [id],
    );
    expect(survives.rowCount).toBe(1);
    expect(survives.rows[0].deleted_at).not.toBeNull();
  });

  it("a DIFFERENT studio's member cannot hard-delete (denied) NOR read this studio's pass", async () => {
    const other = await seedStudio("delete-posture-other");
    const id = await seedElectrolysisPass();
    await expect(
      userQuery(
        other.userId,
        `delete from public.electrolysis_entries where id = $1`,
        [id],
      ),
    ).rejects.toThrow();
    const read = await userQuery(
      other.userId,
      `select id from public.electrolysis_entries where id = $1`,
      [id],
    );
    expect(read.rowCount).toBe(0);
    const survives = await adminQuery(
      `select id from public.electrolysis_entries where id = $1`,
      [id],
    );
    expect(survives.rowCount).toBe(1);
  });
});

describe("D: intentionally-deletable tables still allow member DELETE", () => {
  it("treatment_plan_stages: member DELETE removes the row", async () => {
    const planId = randomUUID();
    await adminQuery(
      `insert into public.treatment_plans (id, studio_id, client_id, name)
       values ($1, $2, $3, 'Harness plan')`,
      [planId, s.studioId, s.clientId],
    );
    const id = randomUUID();
    await adminQuery(
      `insert into public.treatment_plan_stages
         (id, plan_id, studio_id, how_often_unit, visit_length_minutes,
          stage_length_value, stage_length_unit)
       values ($1, $2, $3, 'weekly', 30, 4, 'weeks')`,
      [id, planId, s.studioId],
    );
    const attempt = await userQuery(
      s.userId,
      `delete from public.treatment_plan_stages where id = $1`,
      [id],
    );
    expect(attempt.rowCount).toBe(1);
  });

  it("client_pricing: member DELETE removes the row", async () => {
    const id = randomUUID();
    await adminQuery(
      `insert into public.client_pricing (id, studio_id, service_name, price_cents)
       values ($1, $2, 'Harness 30 min', 5000)`,
      [id, s.studioId],
    );
    const attempt = await userQuery(
      s.userId,
      `delete from public.client_pricing where id = $1`,
      [id],
    );
    expect(attempt.rowCount).toBe(1);
  });
});

describe("D: cross-studio members cannot use the allowed DELETEs either", () => {
  it("a stranger's DELETE on treatment_plan_stages affects zero rows", async () => {
    const stranger = await seedStudio("delete-stranger");
    const planId = randomUUID();
    await adminQuery(
      `insert into public.treatment_plans (id, studio_id, client_id, name)
       values ($1, $2, $3, 'Harness plan')`,
      [planId, s.studioId, s.clientId],
    );
    const id = randomUUID();
    await adminQuery(
      `insert into public.treatment_plan_stages
         (id, plan_id, studio_id, how_often_unit, visit_length_minutes,
          stage_length_value, stage_length_unit)
       values ($1, $2, $3, 'weekly', 30, 4, 'weeks')`,
      [id, planId, s.studioId],
    );
    const attempt = await userQuery(
      stranger.userId,
      `delete from public.treatment_plan_stages where id = $1`,
      [id],
    );
    expect(attempt.rowCount).toBe(0);
    const survives = await adminQuery(
      `select id from public.treatment_plan_stages where id = $1`,
      [id],
    );
    expect(survives.rowCount).toBe(1);
  });
});
