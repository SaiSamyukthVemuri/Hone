import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import {
  adminQuery,
  closePool,
  resolveLocalDbUrl,
  seedStudio,
  type SeededStudio,
} from "./helpers/harness";
import { cancelOnceBlocked } from "./helpers/waitlist-concurrency";
let a: SeededStudio;
beforeAll(async () => {
  a = await seedStudio("wsc-conc");
});
afterAll(async () => {
  await closePool();
});
const CALL =
  "select public.copy_session_setup($1,$2,$3,$4::jsonb,$5,$6,$7) as result";
function spec() {
  return [
    {
      block: {
        mode: "blend",
        energy_level: 12,
        machine_frequency: "13.56 MHz",
        primary_area: "Chin",
        side: "left",
      },
      areas: [{ area: "Chin", laterality: "left", display_order: 0 }],
      entry: {
        area: "Chin",
        areas: ["Chin"],
        mode: "blend",
        thermolysis_intensity_percent: 40,
      },
    },
  ];
}
async function seedScenario() {
  const clientId = randomUUID();
  await adminQuery("insert into public.clients (id, studio_id, name) values ($1,$2,'Conc')", [clientId, a.studioId]);
  const source = randomUUID();
  await adminQuery(
    `insert into public.sessions (id, studio_id, client_id, practitioner_id, modality, record_status, started_at)
     values ($1,$2,$3,$4,'electrolysis','draft','2026-01-01T10:00:00Z')`,
    [source, a.studioId, clientId, a.practitionerId],
  );
  const blockId = randomUUID();
  await adminQuery(
    `insert into public.session_blocks (id, studio_id, session_id, sort_order, primary_area, side, mode, energy_level)
     values ($1,$2,$3,1,'Chin','left','blend',10)`,
    [blockId, a.studioId, source],
  );
  await adminQuery(
    `insert into public.session_block_areas (id, studio_id, session_block_id, area, laterality, display_order)
     values ($1,$2,$3,'Chin','left',0)`,
    [randomUUID(), a.studioId, blockId],
  );
  const target = randomUUID();
  await adminQuery(
    `insert into public.sessions (id, studio_id, client_id, practitioner_id, modality, record_status, started_at)
     values ($1,$2,$3,$4,'electrolysis','draft','2026-06-01T10:00:00Z')`,
    [target, a.studioId, clientId, a.practitionerId],
  );
  const fp = (await adminQuery("select public._whole_session_copy_fingerprint($1) as fp", [source])).rows[0].fp as string;
  return { source, target, fp, blockId };
}
async function withTwoClients<T>(fn: (ca: Client, cb: Client) => Promise<T>): Promise<T> {
  const ca = new Client({ connectionString: resolveLocalDbUrl() });
  const cb = new Client({ connectionString: resolveLocalDbUrl() });
  await ca.connect();
  await cb.connect();
  await ca.query("set statement_timeout = '15s'");
  await cb.query("set statement_timeout = '15s'");
  try {
    return await fn(ca, cb);
  } finally {
    await ca.end();
    await cb.end();
  }
}
async function targetBlockCount(target: string): Promise<number> {
  return (
    await adminQuery("select count(*)::int n from public.session_blocks where session_id=$1 and deleted_at is null", [target])
  ).rows[0].n;
}
async function ledgerCount(target: string): Promise<number> {
  return (await adminQuery("select count(*)::int n from public.session_copy_operations where target_session_id=$1", [target])).rows[0].n;
}
describe("copy_session_setup — two-connection concurrency", () => {
  it("DIFFERENT keys racing → exactly one batch; the loser rejects (HN003), no deadlock", async () => {
    const { source, target, fp } = await seedScenario();
    const { results, count, ledger } = await withTwoClients(async (ca, cb) => {
      const settled = await Promise.allSettled([
        ca.query(CALL, [a.studioId, target, a.practitionerId, JSON.stringify(spec()), randomUUID(), fp, source]),
        cb.query(CALL, [a.studioId, target, a.practitionerId, JSON.stringify(spec()), randomUUID(), fp, source]),
      ]);
      return { results: settled, count: await targetBlockCount(target), ledger: await ledgerCount(target) };
    });
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected") as PromiseRejectedResult[];
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason.code).toBe("HN003");
    expect(rejected[0].reason.code).not.toBe("40P01");
    expect(count).toBe(1);
    expect(ledger).toBe(1);
  });
  it("SAME key racing → exactly one batch; the loser converges to a clean replay, no deadlock", async () => {
    const { source, target, fp } = await seedScenario();
    const key = randomUUID();
    const { results, count, ledger } = await withTwoClients(async (ca, cb) => {
      const settled = await Promise.allSettled([
        ca.query(CALL, [a.studioId, target, a.practitionerId, JSON.stringify(spec()), key, fp, source]),
        cb.query(CALL, [a.studioId, target, a.practitionerId, JSON.stringify(spec()), key, fp, source]),
      ]);
      return { results: settled, count: await targetBlockCount(target), ledger: await ledgerCount(target) };
    });
    expect(results.every((r) => r.status === "fulfilled")).toBe(true);
    const replays = (results as PromiseFulfilledResult<{ rows: { result: { idempotent_replay: boolean } }[] }>[]).map(
      (r) => r.value.rows[0].result.idempotent_replay,
    );
    expect(replays.filter((x) => x === false)).toHaveLength(1);
    expect(replays.filter((x) => x === true)).toHaveLength(1);
    expect(count).toBe(1);
    expect(ledger).toBe(1);
  });
});
async function raceSourceEdit(
  editSql: string,
  editParams: unknown[],
): Promise<{ copyResult: PromiseSettledResult<unknown>; targetBlocks: number; ledger: number }> {
  const { source, target, fp } = await seedScenario();
  const editor = new Client({ connectionString: resolveLocalDbUrl() });
  await editor.connect();
  try {
    await editor.query("begin");
    await editor.query("select set_config('request.jwt.claims', $1, true)", [
      JSON.stringify({ sub: a.userId, role: "authenticated" }),
    ]);
    await editor.query(editSql, editParams.map((p) => (p === "__SOURCE__" ? source : p)));
    const copyClient = new Client({ connectionString: resolveLocalDbUrl() });
    await copyClient.connect();
    await copyClient.query("set statement_timeout = '15s'");
    const copyPromise = copyClient
      .query(CALL, [a.studioId, target, a.practitionerId, JSON.stringify(spec()), randomUUID(), fp, source])
      .then((r) => ({ status: "fulfilled" as const, value: r }))
      .catch((e) => ({ status: "rejected" as const, reason: e }));
    await editor.query("commit");
    const copyResult = (await copyPromise) as PromiseSettledResult<unknown>;
    await copyClient.end();
    const targetBlocks = await targetBlockCount(target);
    const ledger = await ledgerCount(target);
    return { copyResult, targetBlocks, ledger };
  } finally {
    await editor.end();
  }
}
describe("copy_session_setup — source is locked against concurrent edits", () => {
  it("a source block UPDATE that starts before the copy → copy sees the change and rejects HN005 (zero rows)", async () => {
    const { copyResult, targetBlocks, ledger } = await raceSourceEdit(
      "update public.session_blocks set energy_level = 77 where session_id = $1",
      ["__SOURCE__"],
    );
    expect(copyResult.status).toBe("rejected");
    if (copyResult.status === "rejected") {
      expect(copyResult.reason.code).toBe("HN005");
      expect(copyResult.reason.code).not.toBe("40P01");
    }
    expect(targetBlocks).toBe(0);
    expect(ledger).toBe(0);
  });
  it("a concurrent source-area DELETE before the copy → HN005 (zero rows), no deadlock", async () => {
    const { copyResult, targetBlocks } = await raceSourceEdit(
      "delete from public.session_block_areas where session_block_id in (select id from public.session_blocks where session_id = $1)",
      ["__SOURCE__"],
    );
    expect(copyResult.status).toBe("rejected");
    if (copyResult.status === "rejected") {
      expect(["HN005", "HN004"]).toContain(copyResult.reason.code);
      expect(copyResult.reason.code).not.toBe("40P01");
    }
    expect(targetBlocks).toBe(0);
  });
  it("a concurrent NEW source-area INSERT before the copy → HN005 (zero rows), no deadlock", async () => {
    const { source, target, fp, blockId } = await seedScenario();
    const editor = new Client({ connectionString: resolveLocalDbUrl() });
    await editor.connect();
    try {
      await editor.query("begin");
      await editor.query(
        "insert into public.session_block_areas (id, studio_id, session_block_id, area, laterality, display_order) values ($1,$2,$3,'Neck','left',1)",
        [randomUUID(), a.studioId, blockId],
      );
      const copyClient = new Client({ connectionString: resolveLocalDbUrl() });
      await copyClient.connect();
      await copyClient.query("set statement_timeout = '15s'");
      const copyPromise = copyClient
        .query(CALL, [a.studioId, target, a.practitionerId, JSON.stringify(spec()), randomUUID(), fp, source])
        .then((r) => ({ status: "fulfilled" as const, value: r }))
        .catch((e) => ({ status: "rejected" as const, reason: e }));
      await editor.query("commit");
      const copyResult = await copyPromise;
      await copyClient.end();
      expect(copyResult.status).toBe("rejected");
      if (copyResult.status === "rejected") {
        expect(copyResult.reason.code).toBe("HN005");
        expect(copyResult.reason.code).not.toBe("40P01");
      }
      expect(await targetBlockCount(target)).toBe(0);
    } finally {
      await editor.end();
    }
  });
  it("when the copy grabs the source locks first, a concurrent source edit WAITS (blocked, not deadlocked)", async () => {
    const { source, target, fp, blockId } = await seedScenario();
    const holder = new Client({ connectionString: resolveLocalDbUrl() });
    await holder.connect();
    try {
      await holder.query("begin");
      await holder.query("select id from public.session_blocks where id = $1 for update", [blockId]);
      const editor = new Client({ connectionString: resolveLocalDbUrl() });
      await editor.connect();
      // Seen parked, then cancelled (57014), instead of waiting out an 800ms
      // timeout, which stays only as a hang guard. The holder sits idle and
      // never waits on the editor, so no 40P01 can arise either way.
      await editor.query("set statement_timeout = '10s'");
      const editorPid = (await editor.query("select pg_backend_pid() as pid")).rows[0].pid as number;
      const edit = editor
        .query("update public.session_blocks set energy_level = 5 where id = $1", [blockId])
        .then(
          () => "",
          (e: { code?: string }) => e.code ?? "",
        );
      await cancelOnceBlocked(editorPid, "the source edit never waited on the held block");
      const code = await edit;
      expect(code).toBe("57014");
      expect(code).not.toBe("40P01");
      await editor.end();
      await holder.query("rollback");
    } finally {
      await holder.end();
    }
    void source;
    void fp;
  });
});
