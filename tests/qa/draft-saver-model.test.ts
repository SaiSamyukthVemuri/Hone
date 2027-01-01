import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DraftSaver } from "@/lib/note-drafts/draft-saver";
import type { NoteDraftSaveResult } from "@/lib/note-drafts/types";

function rng(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

describe("QA model: DraftSaver never loses the newest text", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  for (let seed = 1; seed <= 400; seed++) {
    it(`seed ${seed}`, async () => {
      const r = rng(seed);
      const server = { body: undefined as string | undefined, revision: 0, generation: "g0" };
      const queue: Array<{ resolve: (x: NoteDraftSaveResult) => void; reject: (e: unknown) => void; body?: string; rev: number; gen: string }> = [];
      let gens = 0;
      const saver = new DraftSaver({
        send: (f, rev, gen) => new Promise((resolve, reject) => queue.push({ resolve, reject, body: f.body, rev, gen })),
        onState: () => {},
        generation: "g0",
        newGeneration: () => `g${++gens}`,
        debounceMs: 100,
        retryMs: [50, 100],
      });
      let typed: string | undefined;
      const log: string[] = [];
      const answer = (mode: "ok" | "error" | "throw") => {
        const q = queue.shift();
        if (!q) return;
        if (mode === "throw") { q.reject(new Error("net")); return; }
        if (mode === "error") { q.resolve({ status: "error" }); return; }
        server.body = q.body;
        server.revision += 1;
        server.generation = q.gen;
        q.resolve({ status: "ok", revision: server.revision, savedAt: "t" });
      };
      for (let step = 0; step < 40; step++) {
        const x = r();
        if (x < 0.35) { typed = `v${step}`; saver.change({ body: typed }); log.push(`type ${typed}`); }
        else if (x < 0.55) { const ms = Math.floor(r() * 200); await vi.advanceTimersByTimeAsync(ms); log.push(`wait ${ms}`); }
        else if (x < 0.7) { answer("ok"); await vi.advanceTimersByTimeAsync(0); log.push("ok"); }
        else if (x < 0.8) { answer(r() < 0.5 ? "error" : "throw"); await vi.advanceTimersByTimeAsync(0); log.push("fail"); }
        else if (x < 0.85) { void saver.flush(); await vi.advanceTimersByTimeAsync(0); log.push("flush"); }
        else if (x < 0.9) { void saver.quiesce(); await vi.advanceTimersByTimeAsync(0); log.push("quiesce"); }
        else if (x < 0.95) { saver.resume(); await vi.advanceTimersByTimeAsync(0); log.push("resume"); }
        else { saver.retry(); await vi.advanceTimersByTimeAsync(0); log.push("retry"); }
        if (typed !== undefined) {
          const latest = saver.latestFields()?.body;
          expect(latest, log.join(", ")).toBe(typed);
        }
      }
      saver.resume();
      for (let i = 0; i < 50; i++) { answer("ok"); await vi.advanceTimersByTimeAsync(200); }
      if (typed !== undefined) {
        expect(server.body, log.join(", ")).toBe(typed);
        expect(saver.hasUnsavedWork(), log.join(", ")).toBe(false);
        expect(saver.snapshot().phase).toBe("saved");
      }
    });
  }
});
