// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DraftSaver, type DraftState } from "@/lib/note-drafts/draft-saver";
import { acquireEntry, latestDraft, resetDraftRegistry, discardEntry, type DraftActions } from "@/lib/note-drafts/draft-registry";
import { sanitizeDraftFields } from "@/lib/note-drafts/sanitize";
import type { NoteDraftFields, NoteDraftKey, NoteDraftSaveResult } from "@/lib/note-drafts/types";

// A save can commit on the server while its answer never reaches the browser (timeout, dropped
// connection). Before this fix, text typed meanwhile was retried at the old revision; the server's
// same-writer retry check (0399 save_client_note_draft) only accepts an identical resend, so it
// answered `conflict` with the writer's OWN earlier text and one tab showed "Another window changed
// this draft." The saver now resends the unanswered write exactly as sent before any newer text, so
// the server decides, by writer and generation, whether it already applied. A real conflict from
// another window is still shown and never resolved automatically.

const GEN = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const GEN_NEW = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const AT = "2026-12-13T15:00:00.000Z";

// Model of save_client_note_draft for one key: revision, generation, writer and fields, the
// same-writer retry check, and a lifecycle that can end (note saved or draft discarded).
class Db {
  row: { revision: number; generation: string; writer: string; fields: NoteDraftFields } | null = null;
  ended = new Set<string>();
  writes = 0;
  expire(): void {
    this.row = null;
  }
  current(): Db["row"] {
    return this.row;
  }
  save(fields: NoteDraftFields, expected: number, generation: string, writer: string): NoteDraftSaveResult {
    if (this.ended.has(generation)) return { status: "cleared", revision: this.row?.revision ?? 0 };
    const r = this.row;
    if (expected === 0 && !r) {
      this.row = { revision: 1, generation, writer, fields };
      this.writes += 1;
      return { status: "ok", revision: 1, savedAt: AT };
    }
    if (r && expected > 0 && r.generation === generation && r.revision === expected) {
      this.row = { revision: r.revision + 1, generation, writer, fields };
      this.writes += 1;
      return { status: "ok", revision: r.revision + 1, savedAt: AT };
    }
    if (!r) return { status: "gone" };
    if (r.generation === generation && r.writer === writer && JSON.stringify(r.fields) === JSON.stringify(fields)) {
      return { status: "ok", revision: r.revision, savedAt: AT };
    }
    return { status: "conflict", revision: r.revision, fields: r.fields, savedAt: AT, generation: r.generation };
  }
  end(generation: string) {
    this.ended.add(generation);
    this.row = null;
  }
}

// What happens to one request on the wire.
type Fate = "deliver" | "lose-answer" | "lose-request";

function tab(db: Db, writer: string, opts: { generation?: string; revision?: number } = {}) {
  const fates: Fate[] = [];
  const states: DraftState[] = [];
  const send = vi.fn(async (f: NoteDraftFields, rev: number, generation: string): Promise<NoteDraftSaveResult> => {
    const fate = fates.shift() ?? "deliver";
    if (fate === "lose-request") throw new Error("network: request never arrived");
    const result = db.save(f, rev, generation, writer);
    if (fate === "lose-answer") throw new Error("network: answer lost after commit");
    return result;
  });
  const saver = new DraftSaver({
    send,
    onState: (s) => states.push(s),
    generation: opts.generation ?? GEN,
    initialRevision: opts.revision ?? 0,
    newGeneration: () => GEN_NEW,
    debounceMs: 1500,
    retryMs: [2000, 4000, 8000],
  });
  const phases = () => states.map((s) => s.phase);
  return { saver, send, fates, last: () => states[states.length - 1], phases };
}

describe("DraftSaver: a save whose answer is lost", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("lost answer after a successful save, no more typing: recovers to saved without a second write", async () => {
    const db = new Db();
    const t = tab(db, "w1");
    t.fates.push("lose-answer");
    t.saver.change({ body: "v1" });
    await vi.advanceTimersByTimeAsync(1500);
    expect(t.last().phase).toBe("error");
    await vi.advanceTimersByTimeAsync(2000);
    expect(t.last().phase).toBe("saved");
    expect(db.row?.fields).toEqual({ body: "v1" });
    expect(db.writes).toBe(1);
    expect(t.phases()).not.toContain("conflict");
  });

  it("typing continues before the retry: the unanswered write is confirmed first, then the newer text is saved; no conflict", async () => {
    const db = new Db();
    const t = tab(db, "w1");
    t.fates.push("lose-answer");
    t.saver.change({ body: "v1" });
    await vi.advanceTimersByTimeAsync(1500);
    t.saver.change({ body: "v2" });
    await vi.advanceTimersByTimeAsync(5000);
    expect(t.send.mock.calls.map((c) => [c[0], c[1]])).toEqual([
      [{ body: "v1" }, 0],
      [{ body: "v1" }, 0],
      [{ body: "v2" }, 1],
    ]);
    expect(t.last().phase).toBe("saved");
    expect(db.row).toMatchObject({ revision: 2, fields: { body: "v2" } });
    expect(t.phases()).not.toContain("conflict");
  });

  it("a request that never arrived, then more typing: the resend applies the earlier text, then the newer text replaces it", async () => {
    const db = new Db();
    const t = tab(db, "w1");
    t.fates.push("lose-request");
    t.saver.change({ body: "v1" });
    await vi.advanceTimersByTimeAsync(1500);
    t.saver.change({ body: "v2" });
    await vi.advanceTimersByTimeAsync(5000);
    expect(t.last().phase).toBe("saved");
    expect(db.row?.fields).toEqual({ body: "v2" });
    expect(t.phases()).not.toContain("conflict");
  });

  it("saves corrected fields after an unanswered payload is refused as invalid", async () => {
    const db = new Db();
    const invalid = { areas: ["a".repeat(201)] };
    const corrected = { areas: ["Chin"] };
    let offline = true;
    const send = vi.fn(async (fields: NoteDraftFields, revision: number, generation: string): Promise<NoteDraftSaveResult> => {
      if (offline) throw new Error("network: request never arrived");
      const validated = sanitizeDraftFields("consultation", fields);
      if (!validated) return { status: "invalid" };
      return db.save(validated, revision, generation, "w1");
    });
    const saver = new DraftSaver({ kind: "consultation", send, onState: () => {}, generation: GEN });

    saver.change(invalid);
    await vi.advanceTimersByTimeAsync(1500);
    offline = false;
    saver.change(corrected);
    await vi.advanceTimersByTimeAsync(1500);
    expect(saver.snapshot().phase).toBe("error");
    expect(saver.latestFields()).toEqual(corrected);
    expect(db.writes).toBe(0);

    saver.retry();
    await vi.advanceTimersByTimeAsync(0);
    expect(send.mock.calls.map(([fields]) => fields)).toEqual([invalid, invalid, corrected]);
    expect(saver.snapshot().phase).toBe("saved");
    expect(db.row?.fields).toEqual(corrected);
    expect(db.writes).toBe(1);
  });

  it("several lost answers in a row, with typing between them: still no conflict, and the latest text is saved", async () => {
    const db = new Db();
    const t = tab(db, "w1");
    t.fates.push("lose-answer", "lose-answer", "lose-request", "lose-answer");
    t.saver.change({ body: "v1" });
    await vi.advanceTimersByTimeAsync(1500);
    t.saver.change({ body: "v2" });
    await vi.advanceTimersByTimeAsync(2000);
    t.saver.change({ body: "v3" });
    await vi.advanceTimersByTimeAsync(4000);
    t.saver.change({ body: "v4" });
    await vi.advanceTimersByTimeAsync(30000);
    expect(t.last().phase).toBe("saved");
    expect(db.row?.fields).toEqual({ body: "v4" });
    expect(t.phases()).not.toContain("conflict");
    expect(await t.saver.flush()).toBe(true);
  });

  it("a newer answer never brings back older text: the last write the server holds is the last text typed", async () => {
    const db = new Db();
    const t = tab(db, "w1");
    t.fates.push("lose-answer");
    t.saver.change({ body: "v1" });
    await vi.advanceTimersByTimeAsync(1500);
    t.saver.change({ body: "v2" });
    t.saver.change({ body: "v3" });
    await vi.advanceTimersByTimeAsync(5000);
    expect(db.row?.fields).toEqual({ body: "v3" });
    expect(t.saver.latestFields()).toEqual({ body: "v3" });
  });
});

describe("DraftSaver: genuine edits from another window are never resolved automatically", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("another window wrote after our lost answer: the conflict is shown with their text, and our newest text is kept", async () => {
    const db = new Db();
    db.save({ body: "restored" }, 0, GEN, "earlier");
    const mine = tab(db, "w1", { revision: 1 });
    const other = tab(db, "w2", { revision: 1 });
    mine.fates.push("lose-request");
    mine.saver.change({ body: "mine 1" });
    await vi.advanceTimersByTimeAsync(1500);
    other.saver.change({ body: "theirs" });
    await vi.advanceTimersByTimeAsync(1500);
    expect(db.row?.fields).toEqual({ body: "theirs" });
    mine.saver.change({ body: "mine 2" });
    await vi.advanceTimersByTimeAsync(5000);
    expect(mine.last()).toMatchObject({ phase: "conflict", theirs: { body: "theirs" } });
    expect(db.row?.fields).toEqual({ body: "theirs" });
    expect(mine.saver.latestFields()).toEqual({ body: "mine 2" });
    mine.saver.keepMine();
    await vi.advanceTimersByTimeAsync(0);
    expect(db.row?.fields).toEqual({ body: "mine 2" });
    expect(mine.last().phase).toBe("saved");
  });

  it("another window saved the SAME text as our unanswered write: matching text is not treated as ours, so it is still a conflict", async () => {
    const db = new Db();
    db.save({ body: "restored" }, 0, GEN, "earlier");
    const mine = tab(db, "w1", { revision: 1 });
    const other = tab(db, "w2", { revision: 1 });
    mine.fates.push("lose-request");
    mine.saver.change({ body: "same words" });
    await vi.advanceTimersByTimeAsync(1500);
    other.saver.change({ body: "same words" });
    await vi.advanceTimersByTimeAsync(1500);
    mine.saver.change({ body: "same words, more" });
    await vi.advanceTimersByTimeAsync(5000);
    expect(mine.last()).toMatchObject({ phase: "conflict", theirs: { body: "same words" } });
    expect(db.row).toMatchObject({ writer: "w2", fields: { body: "same words" } });
  });

  it("the other window's text is never overwritten without a conflict being shown first", async () => {
    const db = new Db();
    db.save({ body: "restored" }, 0, GEN, "earlier");
    const mine = tab(db, "w1", { revision: 1 });
    const other = tab(db, "w2", { revision: 1 });
    mine.fates.push("lose-answer");
    mine.saver.change({ body: "mine" });
    await vi.advanceTimersByTimeAsync(1500);
    other.saver.change({ body: "theirs" });
    await vi.advanceTimersByTimeAsync(10000);
    expect(other.last()).toMatchObject({ phase: "conflict", theirs: { body: "mine" } });
    expect(db.row?.fields).toEqual({ body: "mine" });
  });
});

describe("DraftSaver: the draft's lifecycle ends while a write is unanswered", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("the note was saved elsewhere (lifecycle ended): the resend is told cleared, the text stays, and nothing is written", async () => {
    const db = new Db();
    const t = tab(db, "w1");
    t.fates.push("lose-answer");
    t.saver.change({ body: "v1" });
    await vi.advanceTimersByTimeAsync(1500);
    t.saver.change({ body: "v2" });
    db.end(GEN);
    await vi.advanceTimersByTimeAsync(5000);
    expect(t.last().phase).toBe("cleared");
    expect(t.saver.latestFields()).toEqual({ body: "v2" });
    expect(db.row).toBeNull();
    t.saver.keepAsNew();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.send.mock.calls.at(-1)?.slice(0, 3)).toEqual([{ body: "v2" }, 0, GEN_NEW]);
    expect(db.row).toMatchObject({ generation: GEN_NEW, fields: { body: "v2" } });
  });

  it("discarded and started again: the old unanswered write is never resent into the new draft", async () => {
    const db = new Db();
    const t = tab(db, "w1");
    t.fates.push("lose-answer");
    t.saver.change({ body: "old" });
    await vi.advanceTimersByTimeAsync(1500);
    await t.saver.quiesce();
    db.end(GEN);
    t.saver.settle();
    t.saver.change({ body: "fresh" });
    await vi.advanceTimersByTimeAsync(10000);
    const sent = t.send.mock.calls.map((c) => [c[0], c[1], c[2]]);
    expect(sent).toEqual([
      [{ body: "old" }, 0, GEN],
      [{ body: "fresh" }, 0, GEN_NEW],
    ]);
    expect(t.last().phase).toBe("saved");
    expect(db.row).toMatchObject({ generation: GEN_NEW, fields: { body: "fresh" } });
  });

  it("the draft row expired before the resend: the text is written again as a new row, not lost", async () => {
    const db = new Db();
    db.save({ body: "restored" }, 0, GEN, "earlier");
    const t = tab(db, "w1", { revision: 1 });
    t.fates.push("lose-request");
    t.saver.change({ body: "v1" });
    await vi.advanceTimersByTimeAsync(1500);
    t.saver.change({ body: "v2" });
    db.expire();
    await vi.advanceTimersByTimeAsync(5000);
    expect(t.last().phase).toBe("saved");
    expect(db.current()?.fields).toEqual({ body: "v2" });
  });
});

describe("DraftSaver: navigation and reconnecting", () => {
  const key: NoteDraftKey = { clientId: "c1", kind: "consultation", target: "new" };
  const SCOPE = "practitioner-a:studio-1";
  beforeEach(() => {
    vi.useFakeTimers();
    resetDraftRegistry();
  });
  afterEach(() => vi.useRealTimers());

  it("leaving the page while a save is unanswered keeps the newest text, and coming back finishes it without a conflict", async () => {
    const db = new Db();
    const fates: Fate[] = ["lose-answer"];
    let writer = "";
    const actions: DraftActions = {
      scope: SCOPE,
      discard: async () => ({ ok: true }),
      save: async (input) => {
        writer = input.writer;
        const fate = fates.shift() ?? "deliver";
        if (fate === "lose-request") throw new Error("network");
        const r = db.save(input.fields, input.expectedRevision, input.generation, input.writer);
        if (fate === "lose-answer") throw new Error("network");
        return r;
      },
    };
    const first = acquireEntry(key, null, actions, () => undefined);
    first.saver.change({ body: "v1" });
    await vi.advanceTimersByTimeAsync(1500);
    first.saver.change({ body: "v2" });
    // The editor unmounts (navigation); the entry outlives it.
    expect(latestDraft(key, null, SCOPE)).toMatchObject({ fields: { body: "v2" }, unsaved: true });
    const states: DraftState[] = [];
    const again = acquireEntry(key, null, actions, (s) => states.push(s));
    expect(again.saver).toBe(first.saver);
    expect(await again.saver.flush()).toBe(true);
    expect(again.saver.snapshot().phase).toBe("saved");
    expect(states.map((s) => s.phase)).not.toContain("conflict");
    expect(db.row).toMatchObject({ writer, fields: { body: "v2" } });
    expect(latestDraft(key, null, SCOPE)).toMatchObject({ fields: { body: "v2" }, unsaved: false });
  });

  it("offline for several retries, then reconnected: every word typed offline reaches the server", async () => {
    const db = new Db();
    const t = tab(db, "w1");
    t.fates.push("lose-answer", "lose-request", "lose-request", "lose-request");
    t.saver.change({ body: "a" });
    await vi.advanceTimersByTimeAsync(1500);
    t.saver.change({ body: "ab" });
    await vi.advanceTimersByTimeAsync(2000);
    t.saver.change({ body: "abc" });
    await vi.advanceTimersByTimeAsync(4000);
    expect(t.saver.hasUnsavedWork()).toBe(true);
    await vi.advanceTimersByTimeAsync(8000);
    t.saver.retry();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.last().phase).toBe("saved");
    expect(db.row?.fields).toEqual({ body: "abc" });
    expect(t.phases()).not.toContain("conflict");
  });

  it("discarding while a save is unanswered settles cleanly; a late retry does not revive the old text", async () => {
    const db = new Db();
    const fates: Fate[] = ["lose-answer"];
    const actions: DraftActions = {
      scope: SCOPE,
      discard: async (_k, _s, generation) => {
        db.end(generation);
        return { ok: true };
      },
      save: async (input) => {
        const fate = fates.shift() ?? "deliver";
        const r = db.save(input.fields, input.expectedRevision, input.generation, input.writer);
        if (fate === "lose-answer") throw new Error("network");
        return r;
      },
    };
    const entry = acquireEntry(key, null, actions, () => undefined);
    entry.saver.change({ body: "to discard" });
    await vi.advanceTimersByTimeAsync(1500);
    expect(await discardEntry(entry)).toBe(true);
    await vi.advanceTimersByTimeAsync(30000);
    expect(db.row).toBeNull();
    expect(entry.saver.hasUnsavedWork()).toBe(false);
    expect(latestDraft(key, null, SCOPE)).toBeNull();
  });
});
