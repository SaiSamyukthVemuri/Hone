import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { DraftSaver, type DraftState } from "@/lib/note-drafts/draft-saver";
import type { NoteDraftFields, NoteDraftSaveResult } from "@/lib/note-drafts/types";
import { adminQuery, asUser, closePool, seedStudio, type SeededStudio } from "./helpers/harness";

// A draft save that commits while its answer is lost, run against the real save_client_note_draft.
// The real DraftSaver drives the real RPC; only the network between them is simulated: a request
// can arrive and have its answer lost, or never arrive. Before the client fix, continued typing
// after a lost answer produced a conflict carrying the writer's own text; the database is unchanged
// by the fix, and its guarantees are checked here directly too.

const SAVE = `select * from public.save_client_note_draft($1, $2, $3, $4, $5::jsonb, $6, $7, $8)`;
const DISCARD = `select public.discard_client_note_draft($1, $2, $3, $4, $5) as ok`;
const NOTE = `select public.add_client_clinical_note($1, $2, $3, '{}'::text[], null, $4, $5) as id`;
const KIND = "consultation";
const TARGET = "new";

let s: SeededStudio;
beforeAll(async () => {
  s = await seedStudio("nd-lost");
  await adminQuery(`insert into public.client_note_draft_enabled_studios (studio_id) values ($1) on conflict do nothing`, [s.studioId]);
});
beforeEach(async () => {
  await adminQuery(`delete from public.client_note_drafts where studio_id = $1`, [s.studioId]);
});
afterAll(async () => {
  await closePool();
});

type Row = { status: string; revision: number; fields: NoteDraftFields; updated_at: string | null; generation: string | null };

async function rpc(fields: NoteDraftFields, rev: number, writer: string, generation: string): Promise<Row> {
  return asUser(s.userId, async (q) => (await q(SAVE, [s.studioId, s.clientId, KIND, TARGET, JSON.stringify(fields), rev, writer, generation])).rows[0] as Row);
}

// The same mapping saveNoteDraftAction applies to the RPC's row.
function toResult(row: Row, generation: string): NoteDraftSaveResult {
  const savedAt = row.updated_at ?? new Date().toISOString();
  if (row.status === "ok") return { status: "ok", revision: row.revision, savedAt };
  if (row.status === "conflict") return { status: "conflict", revision: row.revision, fields: row.fields, savedAt, generation: row.generation ?? generation };
  if (row.status === "cleared") return { status: "cleared", revision: row.revision > 0 ? row.revision : 0 };
  if (row.status === "gone" || row.status === "refused" || row.status === "disabled") return { status: row.status };
  return { status: "error" };
}

type Fate = "deliver" | "lose-answer" | "lose-request";

function tab(opts: { generation?: string; revision?: number } = {}) {
  const writer = randomUUID();
  const fates: Fate[] = [];
  const sent: Array<{ fields: NoteDraftFields; rev: number; generation: string }> = [];
  const states: DraftState[] = [];
  const saver = new DraftSaver({
    generation: opts.generation ?? randomUUID(),
    initialRevision: opts.revision ?? 0,
    debounceMs: 5,
    retryMs: [10, 20, 40],
    onState: (st) => states.push(st),
    send: async (fields, rev, generation) => {
      sent.push({ fields, rev, generation });
      const fate = fates.shift() ?? "deliver";
      if (fate === "lose-request") throw new Error("network: request never arrived");
      const row = await rpc(fields, rev, writer, generation);
      if (fate === "lose-answer") throw new Error("network: answer lost after commit");
      return toResult(row, generation);
    },
  });
  // Lets every queued save and retry run to an answer the editor would show.
  const settle = async () => {
    for (let i = 0; i < 30; i++) {
      await saver.flush();
      const phase = saver.snapshot().phase;
      if (phase === "conflict" || phase === "cleared" || !saver.hasUnsavedWork()) return;
      await new Promise((r) => setTimeout(r, 50));
    }
  };
  return { writer, fates, sent, states, saver, settle, phases: () => states.map((x) => x.phase) };
}

async function stored() {
  return (await adminQuery(`select revision, fields, writer, generation, cleared_at from public.client_note_drafts where studio_id = $1 and client_id = $2 and kind = $3 and target = $4`, [s.studioId, s.clientId, KIND, TARGET])).rows[0] as
    | { revision: number; fields: NoteDraftFields; writer: string; generation: string; cleared_at: string | null }
    | undefined;
}

describe("database guarantees the client fix relies on (unchanged)", () => {
  it("a retry carrying DIFFERENT text at the old revision is a conflict, even from the same writer", async () => {
    const writer = randomUUID();
    const g = randomUUID();
    expect((await rpc({ body: "v1" }, 0, writer, g)).status).toBe("ok");
    const retry = await rpc({ body: "v2" }, 0, writer, g);
    expect(retry).toMatchObject({ status: "conflict", revision: 1, fields: { body: "v1" }, generation: g });
  });
  it("an identical resend from the same writer is acknowledged without a second write", async () => {
    const writer = randomUUID();
    const g = randomUUID();
    await rpc({ body: "v1" }, 0, writer, g);
    expect(await rpc({ body: "v1" }, 0, writer, g)).toMatchObject({ status: "ok", revision: 1 });
    expect((await stored())?.revision).toBe(1);
  });
  it("identical text from a DIFFERENT writer is not acknowledged: matching text does not prove who wrote it", async () => {
    const g = randomUUID();
    await rpc({ body: "same" }, 0, randomUUID(), g);
    expect(await rpc({ body: "same" }, 0, randomUUID(), g)).toMatchObject({ status: "conflict", fields: { body: "same" } });
  });
});

describe("DraftSaver against the real save_client_note_draft", () => {
  it("lost answer after a successful save: saved, one write", async () => {
    const t = tab();
    t.fates.push("lose-answer");
    t.saver.change({ body: "v1" });
    await t.settle();
    expect(t.saver.snapshot().phase).toBe("saved");
    expect(await stored()).toMatchObject({ revision: 1, fields: { body: "v1" }, writer: t.writer });
  });

  it("continued typing before the retry: no conflict, and the newest text is stored", async () => {
    const t = tab();
    t.fates.push("lose-answer");
    t.saver.change({ body: "v1" });
    await t.saver.flush();
    expect(t.saver.snapshot().phase).toBe("error");
    t.saver.change({ body: "v2" });
    await t.settle();
    expect(t.phases()).not.toContain("conflict");
    expect(t.saver.snapshot().phase).toBe("saved");
    expect(await stored()).toMatchObject({ revision: 2, fields: { body: "v2" }, writer: t.writer });
  });

  it("several consecutive lost answers with typing between them: no conflict, newest text stored", async () => {
    const t = tab();
    t.fates.push("lose-answer", "lose-answer", "lose-request", "lose-answer");
    for (const body of ["v1", "v2", "v3", "v4"]) {
      t.saver.change({ body });
      await t.saver.flush();
    }
    await t.settle();
    expect(t.phases()).not.toContain("conflict");
    expect(t.saver.snapshot().phase).toBe("saved");
    expect((await stored())?.fields).toEqual({ body: "v4" });
  });

  it("reconnecting after several requests never arrived: everything typed offline is stored", async () => {
    const t = tab();
    t.fates.push("lose-answer", "lose-request", "lose-request", "lose-request");
    for (const body of ["a", "ab", "abc"]) {
      t.saver.change({ body });
      await t.saver.flush();
    }
    expect(t.saver.hasUnsavedWork()).toBe(true);
    t.saver.retry();
    await t.settle();
    expect(t.phases()).not.toContain("conflict");
    expect((await stored())?.fields).toEqual({ body: "abc" });
  });

  it("a genuine edit from another window is shown as a conflict, never resolved automatically; Keep mine then saves", async () => {
    const g = randomUUID();
    await rpc({ body: "restored" }, 0, randomUUID(), g);
    const mine = tab({ generation: g, revision: 1 });
    const other = tab({ generation: g, revision: 1 });
    mine.fates.push("lose-request");
    mine.saver.change({ body: "mine 1" });
    await mine.saver.flush();
    other.saver.change({ body: "theirs" });
    await other.settle();
    mine.saver.change({ body: "mine 2" });
    await mine.settle();
    expect(mine.saver.snapshot()).toMatchObject({ phase: "conflict", theirs: { body: "theirs" } });
    expect((await stored())?.fields).toEqual({ body: "theirs" });
    expect(mine.saver.latestFields()).toEqual({ body: "mine 2" });
    mine.saver.keepMine();
    await mine.settle();
    expect(mine.saver.snapshot().phase).toBe("saved");
    expect((await stored())?.fields).toEqual({ body: "mine 2" });
  });

  it("another window saved the same words our unanswered write carried: still a conflict", async () => {
    const g = randomUUID();
    await rpc({ body: "restored" }, 0, randomUUID(), g);
    const mine = tab({ generation: g, revision: 1 });
    const other = tab({ generation: g, revision: 1 });
    mine.fates.push("lose-request");
    mine.saver.change({ body: "same words" });
    await mine.saver.flush();
    other.saver.change({ body: "same words" });
    await other.settle();
    mine.saver.change({ body: "same words, more" });
    await mine.settle();
    expect(mine.saver.snapshot()).toMatchObject({ phase: "conflict", theirs: { body: "same words" } });
    expect(await stored()).toMatchObject({ fields: { body: "same words" }, writer: other.writer });
  });

  it("the draft is discarded while a save is unanswered, then a new draft starts: the old text is never resent", async () => {
    const t = tab();
    t.fates.push("lose-answer");
    t.saver.change({ body: "old" });
    await t.saver.flush();
    const oldGen = t.saver.currentGeneration();
    await t.saver.quiesce();
    const discarded = await asUser(s.userId, async (q) => (await q(DISCARD, [s.studioId, s.clientId, KIND, TARGET, oldGen])).rows[0].ok as boolean);
    expect(discarded).toBe(true);
    t.saver.settle();
    t.saver.change({ body: "fresh" });
    await t.settle();
    expect(t.sent.filter((x) => x.generation === oldGen).every((x) => x.fields.body === "old")).toBe(true);
    expect(t.sent.at(-1)).toMatchObject({ fields: { body: "fresh" }, rev: 0 });
    expect(await stored()).toMatchObject({ fields: { body: "fresh" }, generation: t.saver.currentGeneration(), cleared_at: null });
  });

  it("the note is saved while a draft save is unanswered: the editor is told cleared, its text is kept, nothing is written", async () => {
    const t = tab();
    t.fates.push("lose-answer");
    t.saver.change({ body: "v1" });
    await t.saver.flush();
    const g = t.saver.currentGeneration();
    await asUser(s.userId, async (q) => q(NOTE, [s.clientId, KIND, "the saved note", null, g]));
    t.saver.change({ body: "v2" });
    await t.settle();
    expect(t.saver.snapshot().phase).toBe("cleared");
    expect(t.saver.latestFields()).toEqual({ body: "v2" });
    expect((await stored())?.cleared_at).not.toBeNull();
  });
});
