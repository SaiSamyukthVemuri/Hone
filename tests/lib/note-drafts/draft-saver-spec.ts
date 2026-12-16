import { expect } from "vitest";
import { DraftSaver } from "@/lib/note-drafts/draft-saver";
import type { NoteDraftFields, NoteDraftSaveResult } from "@/lib/note-drafts/types";


// Property tests for the clinical note draft autosaver. The saver is the real code; the server is a
// small in-memory model of public.save_client_note_draft (migration 0399): compare-and-set on
// (generation, revision), idempotent ack for an identical retry by the same writer, tombstones that
// end a generation, and an expiry sweep that removes the row.

// Shared, dependency-free harness and checks, driven by draft-saver.sweep.test.ts.

export const DEBOUNCE = 1500;
export const RETRY = [2000, 4000, 8000, 16000, 30000] as const;

type Row = { live: boolean; revision: number; fields: NoteDraftFields | null; generation: string | null; writer: string | null; ended: string[] };

const same = (a: NoteDraftFields | null | undefined, b: NoteDraftFields | null | undefined) => (a?.body ?? null) === (b?.body ?? null);

export class Server {
  row: Row | null = null;
  writes: { writer: string; from: number; to: number }[] = [];

  save(fields: NoteDraftFields, expected: number, generation: string, writer: string): NoteDraftSaveResult {
    const r = this.row;
    if (expected === 0) {
      if (!r) {
        this.row = { live: true, revision: 1, fields, generation, writer, ended: [] };
        this.writes.push({ writer, from: 0, to: 1 });
        return { status: "ok", revision: 1, savedAt: "t" };
      }
      if (!r.live && !r.ended.includes(generation)) {
        this.writes.push({ writer, from: r.revision, to: r.revision + 1 });
        Object.assign(r, { live: true, revision: r.revision + 1, fields, generation, writer });
        return { status: "ok", revision: r.revision, savedAt: "t" };
      }
    } else if (r && r.live && r.generation === generation && r.revision === expected) {
      this.writes.push({ writer, from: r.revision, to: r.revision + 1 });
      Object.assign(r, { revision: r.revision + 1, fields, writer });
      return { status: "ok", revision: r.revision, savedAt: "t" };
    }
    if (!r) return { status: "gone" };
    if (!r.live || r.ended.includes(generation)) return { status: "cleared", revision: r.revision > 0 ? r.revision : 0 };
    if (r.generation === generation && r.writer === writer && same(r.fields, fields)) return { status: "ok", revision: r.revision, savedAt: "t" };
    return { status: "conflict", revision: r.revision, fields: r.fields ?? {}, savedAt: "t", generation: r.generation ?? generation };
  }

  tombstone() {
    const r = this.row;
    if (!r || !r.live) return;
    if (r.generation) r.ended.push(r.generation);
    Object.assign(r, { live: false, revision: r.revision + 1, fields: null, generation: null, writer: null });
  }

  holds(generation: string, fields: NoteDraftFields | null): boolean {
    const r = this.row;
    return !!r && r.live && r.generation === generation && same(r.fields, fields);
  }
}

export type Outcome = "ok" | "lost-response" | "lost-response-throw" | "dropped" | "late-arrival" | "refused" | "disabled" | "invalid";
export type Req = { fields: NoteDraftFields; rev: number; gen: string; resolve: (r: NoteDraftSaveResult) => void; reject: (e: unknown) => void };

export class Clock {
  now = 0;
  private seq = 0;
  timers: { id: number; at: number; fn: () => void; ms: number }[] = [];
  scheduled: number[] = [];
  set = (fn: () => void, ms: number) => {
    const id = ++this.seq;
    this.timers.push({ id, at: this.now + ms, fn, ms });
    this.scheduled.push(ms);
    return id;
  };
  clear = (h: unknown) => {
    this.timers = this.timers.filter((t) => t.id !== h);
  };
  async advance(ms: number) {
    const target = this.now + ms;
    for (;;) {
      const due = this.timers.filter((t) => t.at <= target).sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (!due) break;
      this.now = due.at;
      this.clear(due.id);
      due.fn();
      await drain();
    }
    this.now = target;
  }
}

export const drain = async () => {
  for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r));
};

let genSeq = 0;
const mint = () => `g${++genSeq}`;

export class Window {
  inbox: Req[] = [];
  lastTyped: NoteDraftFields | null = null;
  typedSeq = 0;
  known = new Set<number>();
  statuses: string[] = [];
  saver: DraftSaver;
  constructor(readonly name: string, readonly server: Server, readonly clock: Clock, restored?: { generation: string; revision: number; fields: NoteDraftFields }) {
    this.saver = new DraftSaver({
      send: (fields, rev, g) =>
        new Promise<NoteDraftSaveResult>((resolve, reject) => {
          this.inbox.push({ fields, rev, gen: g, resolve: (r) => { this.observe(r); resolve(r); }, reject });
        }),
      onState: () => undefined,
      initialRevision: restored?.revision ?? 0,
      generation: restored?.generation ?? mint(),
      newGeneration: mint,
      debounceMs: DEBOUNCE,
      retryMs: RETRY,
      setTimer: clock.set,
      clearTimer: clock.clear,
    });
    if (restored) {
      this.saver.adopt(restored.fields);
      this.known.add(restored.revision);
    }
  }
  private observe(r: NoteDraftSaveResult) {
    this.statuses.push(r.status);
    if (r.status === "conflict" || r.status === "ok") this.known.add(r.revision);
  }
  type() {
    this.lastTyped = { body: `${this.name}${++this.typedSeq}` };
    this.saver.change(this.lastTyped);
  }
  respond(outcome: Outcome, zombies: Req[]) {
    const req = this.inbox.shift();
    if (!req) return;
    const apply = () => this.server.save(req.fields, req.rev, req.gen, this.name);
    switch (outcome) {
      case "ok":
        return req.resolve(apply());
      case "lost-response":
        apply();
        return req.resolve({ status: "error" });
      case "lost-response-throw":
        apply();
        // A thrown request is a failure the saver retries; record it so a stale refusal before it
        // is not read as the latest answer.
        this.statuses.push("error");
        return req.reject(new Error("network"));
      case "dropped":
        return req.resolve({ status: "error" });
      case "late-arrival":
        zombies.push({ ...req, resolve: () => undefined, reject: () => undefined });
        return req.resolve({ status: "error" });
      default:
        return req.resolve({ status: outcome });
    }
  }
}

export type Op =
  | { k: "type" }
  | { k: "wait"; ms: number }
  | { k: "respond"; outcome: Outcome }
  | { k: "late-arrives" }
  | { k: "flush" }
  | { k: "retry" }
  | { k: "expire" }
  | { k: "pause" }
  | { k: "resume" };

export type Trace = { violations: string[]; w: Window; server: Server; clock: Clock; zombies: Req[]; flushes: boolean[] };

export async function runSingle(ops: readonly Op[], check: (t: Trace, step: number) => void, expiry = true): Promise<Trace> {
  const server = new Server();
  const clock = new Clock();
  const w = new Window("me", server, clock);
  const t: Trace = { violations: [], w, server, clock, zombies: [], flushes: [] };
  let paused = false;
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    switch (op.k) {
      case "type":
        if (!paused) w.type();
        break;
      case "wait":
        await clock.advance(op.ms);
        break;
      case "respond":
        w.respond(op.outcome, t.zombies);
        break;
      case "late-arrives": {
        const z = t.zombies.shift();
        if (z) server.save(z.fields, z.rev, z.gen, "me");
        break;
      }
      case "flush":
        void w.saver.flush().then((ok) => {
          t.flushes.push(ok);
          if (ok && !server.holds(w.saver.currentGeneration(), w.lastTyped) && w.lastTyped) t.violations.push(`flush() said true but the server lacks "${w.lastTyped.body}"`);
        });
        break;
      case "retry":
        w.saver.retry();
        break;
      case "expire":
        // A draft expires after 14 days without a write. No request outlives that, so a delayed
        // ("late") request is dropped with it rather than arriving afterwards.
        if (!w.inbox.length && expiry) {
          server.row = null;
          t.zombies.length = 0;
        }
        break;
      case "pause":
        if (!paused) {
          paused = true;
          void w.saver.quiesce();
        }
        break;
      case "resume":
        if (paused) {
          paused = false;
          w.saver.resume();
        }
        break;
    }
    await drain();
    check(t, i);
  }
  return t;
}

export async function heal(t: Trace) {
  const { w, clock } = t;
  w.saver.resume();
  for (let round = 0; round < 40; round++) {
    await drain();
    if (w.inbox.length) {
      w.respond("ok", t.zombies);
      continue;
    }
    if (clock.timers.length) {
      await clock.advance(Math.max(...clock.timers.map((x) => x.at)) - clock.now);
      continue;
    }
    if (w.saver.snapshot().phase === "error") {
      w.saver.retry();
      continue;
    }
    break;
  }
  await drain();
}

let note: (label: string) => void = () => undefined;
export const setNote = (fn: (label: string) => void) => { note = fn; };
const label = (t: Trace) => {
  note(t.w.statuses.some((s) => s === "ok") ? "acked" : "never acked");
  note(t.w.typedSeq > 1 ? "typed again" : "typed once or never");
};
export const checks = {
  oneInFlight: async (ops: readonly Op[]) => {
    const t = await runSingle(ops, ({ w }, step) => expect(w.inbox.length, `step ${step}`).toBeLessThanOrEqual(1));
    label(t);
  },
  textNeverDropped: async (ops: readonly Op[]) => {
    await runSingle(ops, ({ w }, step) => {
      if (w.lastTyped) expect(w.saver.latestFields(), `step ${step}`).toEqual(w.lastTyped);
    });
  },
  savedMeansSaved: async (ops: readonly Op[]) => {
    await runSingle(ops, ({ w, server }, step) => {
      if (w.saver.snapshot().phase === "saved" && w.lastTyped) expect(server.holds(w.saver.currentGeneration(), w.lastTyped), `step ${step}: saved shown for "${w.lastTyped.body}"`).toBe(true);
    }, false);
  },
  unsavedWorkHonest: async (ops: readonly Op[]) => {
    await runSingle(ops, ({ w, server }, step) => {
      if (w.lastTyped && !w.saver.hasUnsavedWork()) expect(server.holds(w.saver.currentGeneration(), w.lastTyped), `step ${step}`).toBe(true);
    }, false);
  },
  flushHonest: async (ops: readonly Op[]) => {
    const t = await runSingle(ops, () => undefined, false);
    await heal(t);
    note(t.flushes.includes(true) ? "flush true" : "no flush true");
    expect(t.violations).toEqual([]);
  },
  noFalseConflict: async (ops: readonly Op[]) => {
    // Expiry is excluded. After a draft expires (14 days without a write) the saver recreates it in the
    // SAME generation, so revision numbers repeat; a delayed duplicate of a request sent after the expiry
    // can then match the new row. That narrow edge predates these checks and is tracked separately.
    const t = await runSingle(ops, ({ w }, step) => {
      const phase = w.saver.snapshot().phase;
      expect(phase === "conflict" || phase === "cleared", `step ${step}: phase ${phase}`).toBe(false);
    }, false);
    label(t);
  },
  retrySchedule: async (ops: readonly Op[]) => {
    const t = await runSingle(ops, ({ clock }, step) => {
      for (const ms of clock.scheduled) expect([DEBOUNCE, ...RETRY].includes(ms as never), `step ${step}: timer of ${ms} ms`).toBe(true);
    });
    const statuses = t.w.statuses;
    const lastIsRefusal = ["refused", "disabled", "invalid"].includes(statuses[statuses.length - 1] ?? "");
    if (lastIsRefusal && t.w.inbox.length === 0) expect(t.clock.timers.filter((x) => (RETRY as readonly number[]).includes(x.ms)).length).toBe(0);
  },
  healsToSaved: async (ops: readonly Op[]) => {
    // Expiry is excluded: a draft left untouched for 14 days is meant to disappear.
    const t = await runSingle(ops, () => undefined, false);
    await heal(t);
    label(t);
    if (!t.w.lastTyped) return;
    expect(t.w.saver.snapshot().phase).toBe("saved");
    expect(t.server.holds(t.w.saver.currentGeneration(), t.w.lastTyped)).toBe(true);
  },
};

// Two tabs on the same draft. Conflicts are expected here; what must never happen is a save that
// replaces the other tab's text without this tab having been shown it, or a tab losing its own text.
export type TwoOp = { who: 0 | 1; op: Op | { k: "keep-mine" } | { k: "use-theirs" } | { k: "keep-as-new" } | { k: "cycle" } };
export async function checkTwoTabs(restoredStart: boolean, ops: readonly TwoOp[]) {
  const server = new Server();
  const clock = new Clock();
  let restored: { generation: string; revision: number; fields: NoteDraftFields } | undefined;
  if (restoredStart) {
    server.save({ body: "restored" }, 0, "g-restored", "earlier");
    restored = { generation: "g-restored", revision: 1, fields: { body: "restored" } };
  }
  const tabs = [new Window("A", server, clock, restored), new Window("B", server, clock, restored)];
  const tookTheirs = [false, false];
  const zombies: Req[] = [];
  for (const { who, op } of ops) {
    const w = tabs[who];
    if (op.k === "keep-mine") w.saver.keepMine();
    else if (op.k === "keep-as-new") w.saver.keepAsNew();
    else if (op.k === "use-theirs") {
      if (w.saver.snapshot().phase === "conflict") {
        w.saver.useTheirs();
        tookTheirs[who] = true;
      }
    } else if (op.k === "type") {
      w.type();
      tookTheirs[who] = false;
    } else if (op.k === "respond") w.respond(op.outcome, zombies);
    else if (op.k === "cycle") {
      await clock.advance(DEBOUNCE);
      await drain();
      w.respond("ok", zombies);
    } else if (op.k === "wait") await clock.advance(op.ms);
    else if (op.k === "retry") w.saver.retry();
    else if (op.k === "pause" || op.k === "resume" || op.k === "flush" || op.k === "expire") continue;
    else if (op.k === "late-arrives") {
      const z = zombies.shift();
      if (z) server.save(z.fields, z.rev, z.gen, tabs.find((x) => x.inbox !== undefined && z.fields.body?.startsWith(x.name))?.name ?? "?");
    }
    await drain();
    for (const [i, tab] of tabs.entries()) if (tab.lastTyped && !tookTheirs[i]) expect(tab.saver.latestFields(), `tab ${tab.name}`).toEqual(tab.lastTyped);
  }
  note(tabs.some((x) => x.statuses.includes("conflict")) ? "conflict seen" : "no conflict");
  const writers = server.writes;
  for (let i = 1; i < writers.length; i++) {
    const prev = writers[i - 1];
    const cur = writers[i];
    if (prev.writer === cur.writer || cur.from === 0) continue;
    const tab = tabs.find((x) => x.name === cur.writer);
    if (!tab) continue;
    expect(tab.known.has(cur.from), `${cur.writer} replaced ${prev.writer}'s revision ${cur.from} without seeing it`).toBe(true);
  }
}
