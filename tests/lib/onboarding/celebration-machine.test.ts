import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import {
  INITIAL_CELEBRATION_STATE,
  celebrationReducer,
  isCelebrationSpent,
  type CelebrationEvent,
  type CelebrationState,
} from "@/lib/onboarding/celebration-machine";
import type { OnboardingModel } from "@/lib/onboarding/steps";

function serverModel(shouldCelebrate: boolean): OnboardingModel {
  return {
    steps: [],
    currentStep: "done",
    doneCount: 6,
    totalCount: 6,
    requiredComplete: true,
    isComplete: false,
    shouldCelebrate,
    dismissed: false,
    publicBookingUrl: "https://example.test/book/studio",
  };
}

function drive(
  events: CelebrationEvent[],
  from: CelebrationState = INITIAL_CELEBRATION_STATE,
): CelebrationState {
  return events.reduce(celebrationReducer, from);
}

const showing = (n: number): CelebrationEvent[] => [
  { type: "CELEBRATION_SHOWN", showing: n },
  { type: "STAMP_STARTED", showing: n },
];

describe("celebration machine — the deferred model is resolved, never dropped", () => {
  it("the exact P3: a retry's stamp cannot be spent by a previous showing's close", () => {
    const afterRetry = drive([
      { type: "SERVER_MODEL_ARRIVED", model: serverModel(true) }, //  1
      ...showing(1), //  2, 3
      { type: "OWNER_CLOSED_AFTER_SHOWING" }, //  4
      { type: "SERVER_MODEL_ARRIVED", model: serverModel(true) }, //  5, 6, 7
      { type: "STAMP_REFUSED_OR_FAILED", showing: 1 }, //  8, 9, 10, 11
      ...showing(2), // 12, 13
      { type: "STAMP_SUCCEEDED", showing: 2 },
    ]);
    expect(isCelebrationSpent(afterRetry)).toBe(false);
  });

  it("a positive model deferred during a REFUSED stamp is applied when it settles", () => {
    const beforeSettle = drive([
      { type: "SERVER_MODEL_ARRIVED", model: serverModel(true) }, // 1
      ...showing(1), // 2, 3
      { type: "OWNER_CLOSED_AFTER_SHOWING" }, // 4
      { type: "SERVER_MODEL_ARRIVED", model: serverModel(true) },
    ]);

    expect(beforeSettle.inFlight).toBe(1);
    expect(beforeSettle.deferred).not.toBeNull();
    expect(beforeSettle.closed).toBe(1);

    const settled = celebrationReducer(beforeSettle, {
      type: "STAMP_REFUSED_OR_FAILED",
      showing: 1,
    });

    expect(settled.deferred).toBeNull();
    expect(settled.closed).toBe(0);
    expect(settled.stampConfirmed).toBe(false);
    expect(isCelebrationSpent(settled)).toBe(false);

    const retried = drive(
      [
        ...showing(2),
        { type: "STAMP_SUCCEEDED", showing: 2 },
      ],
      settled,
    );

    expect(isCelebrationSpent(retried)).toBe(false);
    expect(
      isCelebrationSpent(
        celebrationReducer(retried, { type: "OWNER_CLOSED_AFTER_SHOWING" }),
      ),
    ).toBe(true);
  });

  it("a positive model deferred during a SUCCESSFUL stamp cannot undo the consumption", () => {
    const settled = drive([
      { type: "SERVER_MODEL_ARRIVED", model: serverModel(true) },
      ...showing(1),
      { type: "OWNER_CLOSED_AFTER_SHOWING" },
      { type: "SERVER_MODEL_ARRIVED", model: serverModel(true) },
      { type: "STAMP_SUCCEEDED", showing: 1 },
    ]);

    expect(settled.deferred).toBeNull();
    expect(isCelebrationSpent(settled)).toBe(true);
  });

  it("holds the newest model when several arrive during one request", () => {
    const last = serverModel(true);
    const state = drive([
      ...showing(1),
      { type: "SERVER_MODEL_ARRIVED", model: serverModel(true) },
      { type: "SERVER_MODEL_ARRIVED", model: last },
    ]);
    expect(state.deferred).toBe(last);
  });

  it("never strands a deferred model: a thrown or failed action still settles", () => {
    const state = drive([
      ...showing(1),
      { type: "OWNER_CLOSED_AFTER_SHOWING" },
      { type: "SERVER_MODEL_ARRIVED", model: serverModel(true) },
      { type: "STAMP_REFUSED_OR_FAILED", showing: 1 },
    ]);
    expect(state.inFlight).toBe(0);
    expect(state.deferred).toBeNull();
  });
});

describe("celebration machine — required deterministic controls", () => {
  it("A: an ordinary successful stamp is spent once and does not replay", () => {
    const shownAndStamped = drive([
      { type: "SERVER_MODEL_ARRIVED", model: serverModel(true) },
      ...showing(1),
      { type: "STAMP_SUCCEEDED", showing: 1 },
    ]);
    expect(isCelebrationSpent(shownAndStamped)).toBe(false);

    const closed = celebrationReducer(shownAndStamped, {
      type: "OWNER_CLOSED_AFTER_SHOWING",
    });
    expect(isCelebrationSpent(closed)).toBe(true);
    expect(isCelebrationSpent(closed)).toBe(true);
  });

  it("B: a refused stamp leaves the celebration owed", () => {
    const refused = drive([
      { type: "SERVER_MODEL_ARRIVED", model: serverModel(true) },
      ...showing(1),
      { type: "STAMP_REFUSED_OR_FAILED", showing: 1 },
      { type: "OWNER_CLOSED_AFTER_SHOWING" },
    ]);
    expect(refused.stampConfirmed).toBe(false);
    expect(isCelebrationSpent(refused)).toBe(false);

    const authoritative = celebrationReducer(refused, {
      type: "SERVER_MODEL_ARRIVED",
      model: serverModel(true),
    });
    expect(authoritative.closed).toBe(0);
    expect(isCelebrationSpent(authoritative)).toBe(false);
  });

  it("C: closing before the stamp resolves still settles correctly", () => {
    const settled = drive([
      { type: "SERVER_MODEL_ARRIVED", model: serverModel(true) },
      ...showing(1),
      { type: "OWNER_CLOSED_AFTER_SHOWING" },
      { type: "STAMP_SUCCEEDED", showing: 1 },
    ]);
    expect(isCelebrationSpent(settled)).toBe(true);
  });

  it("F: after a refusal, a fresh positive model makes it eligible again", () => {
    const stuck = drive([
      ...showing(1),
      { type: "STAMP_REFUSED_OR_FAILED", showing: 1 },
      { type: "OWNER_CLOSED_AFTER_SHOWING" },
    ]);
    expect(stuck.closed).not.toBe(0);

    const fresh = celebrationReducer(stuck, {
      type: "SERVER_MODEL_ARRIVED",
      model: serverModel(true),
    });
    expect(fresh.closed).toBe(0);
    expect(isCelebrationSpent(fresh)).toBe(false);
  });

  it("F: retiring suppression keeps the on-screen showing closable", () => {
    const retired = drive([
      ...showing(1),
      { type: "STAMP_REFUSED_OR_FAILED", showing: 1 },
      { type: "OWNER_CLOSED_AFTER_SHOWING" },
      { type: "SERVER_MODEL_ARRIVED", model: serverModel(true) },
    ]);
    expect(retired.closed).toBe(0);
    expect(retired.live).not.toBe(0);
    const closedAgain = celebrationReducer(retired, {
      type: "OWNER_CLOSED_AFTER_SHOWING",
    });
    expect(closedAgain.closed).toBe(retired.live);
  });

  it("G: with no showing, a close spends nothing", () => {
    const closed = drive([
      { type: "SERVER_MODEL_ARRIVED", model: serverModel(false) },
      { type: "OWNER_CLOSED_AFTER_SHOWING" },
    ]);
    expect(closed.closed).toBe(0);
    expect(isCelebrationSpent(closed)).toBe(false);
  });
});

describe("celebration machine — what the client may never do", () => {
  it("never permanently spends a server-owed celebration after a refusal", () => {
    let state = drive([...showing(1)]);
    for (let n = 1; n <= 3; n += 1) {
      state = drive(
        [
          { type: "STAMP_REFUSED_OR_FAILED", showing: n },
          { type: "OWNER_CLOSED_AFTER_SHOWING" },
          ...showing(n + 1),
        ],
        state,
      );
      expect(isCelebrationSpent(state)).toBe(false);
    }
  });

  it("never lets an old close apply to a later distinct attempt", () => {
    const state = drive([
      ...showing(1),
      { type: "OWNER_CLOSED_AFTER_SHOWING" }, // close belongs to showing 1
      { type: "STAMP_REFUSED_OR_FAILED", showing: 1 },
      ...showing(2), // a distinct attempt
      { type: "STAMP_SUCCEEDED", showing: 2 },
    ]);
    expect(state.closed).not.toBe(state.live);
    expect(isCelebrationSpent(state)).toBe(false);
  });

  it("never discards a server model merely because it arrived during a request", () => {
    const during = drive([
      ...showing(1),
      { type: "OWNER_CLOSED_AFTER_SHOWING" },
      { type: "SERVER_MODEL_ARRIVED", model: serverModel(true) },
    ]);
    expect(during.seen).toBe(during.deferred);
    expect(during.deferred).not.toBeNull();
  });

  it("retains a durable success from a superseded showing, without spending it", () => {
    const state = drive([
      ...showing(1),
      ...showing(2), // showing 2 supersedes showing 1's request
      { type: "STAMP_SUCCEEDED", showing: 1 },
    ]);
    expect(state.stampConfirmed).toBe(true);
    expect(state.inFlight).toBe(2);
    expect(isCelebrationSpent(state)).toBe(false);
  });

  it("a superseded FAILURE retracts nothing and clears nothing", () => {
    const state = drive([
      ...showing(1),
      { type: "STAMP_SUCCEEDED", showing: 1 },
      ...showing(2),
      { type: "STAMP_REFUSED_OR_FAILED", showing: 1 },
    ]);
    expect(state.stampConfirmed).toBe(true);
    expect(state.inFlight).toBe(2);
  });

  it("a durable stamp survives supersession and a later failure", () => {
    const settled = drive([
      { type: "SERVER_MODEL_ARRIVED", model: serverModel(true) },
      ...showing(1),
      { type: "OWNER_CLOSED_AFTER_SHOWING" }, // closes showing 1
      ...showing(2), // reopened while request 1 is still pending
      { type: "STAMP_SUCCEEDED", showing: 1 }, // the write DID land
      { type: "STAMP_REFUSED_OR_FAILED", showing: 2 },
    ]);
    expect(isCelebrationSpent(settled)).toBe(false);
    const closed = celebrationReducer(settled, {
      type: "OWNER_CLOSED_AFTER_SHOWING",
    });
    expect(closed.stampConfirmed).toBe(true);
    expect(isCelebrationSpent(closed)).toBe(true);
  });

  it("a deferred model cannot retract a success recorded while it waited", () => {
    const settled = drive([
      { type: "SERVER_MODEL_ARRIVED", model: serverModel(true) },
      ...showing(1),
      ...showing(2), // showing 2 supersedes showing 1's request
      { type: "SERVER_MODEL_ARRIVED", model: serverModel(true) },
      { type: "STAMP_SUCCEEDED", showing: 1 }, // the write DID land
      { type: "STAMP_REFUSED_OR_FAILED", showing: 2 },
    ]);
    expect(settled.stampConfirmed).toBe(true);
    const closed = celebrationReducer(settled, {
      type: "OWNER_CLOSED_AFTER_SHOWING",
    });
    expect(isCelebrationSpent(closed)).toBe(true);
  });

  it("a positive model arriving after a confirmed stamp retracts nothing", () => {
    const spent = drive([
      ...showing(1),
      { type: "STAMP_SUCCEEDED", showing: 1 },
      { type: "OWNER_CLOSED_AFTER_SHOWING" },
    ]);
    expect(isCelebrationSpent(spent)).toBe(true);

    const after = celebrationReducer(spent, {
      type: "SERVER_MODEL_ARRIVED",
      model: serverModel(true),
    });
    expect(after.stampConfirmed).toBe(true);
    expect(after.closed).toBe(spent.closed);
    expect(isCelebrationSpent(after)).toBe(true);
  });

  it("treats a client-only re-render as saying nothing new", () => {
    const model = serverModel(true);
    const once = drive([
      ...showing(1),
      { type: "STAMP_SUCCEEDED", showing: 1 },
      { type: "OWNER_CLOSED_AFTER_SHOWING" },
      { type: "SERVER_MODEL_ARRIVED", model },
    ]);
    expect(celebrationReducer(once, { type: "SERVER_MODEL_ARRIVED", model })).toBe(
      once,
    );
  });
});

describe("celebration machine — the durable premise", () => {
  const ROOT = path.resolve(__dirname, "../../..");
  const migrationsDir = path.join(ROOT, "supabase/migrations");
  const migrations = readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .map((f) => [f, readFileSync(path.join(migrationsDir, f), "utf8")] as const);

  it("finds the migrations, so this guard cannot pass vacuously", () => {
    expect(migrations.length).toBeGreaterThan(100);
    expect(
      migrations.filter(([, sql]) => /celebrated_at/.test(sql)).length,
    ).toBeGreaterThan(0);
  });

  it("no migration ever clears or re-stamps celebrated_at", () => {
    for (const [file, sql] of migrations) {
      const assignments =
        sql.match(/celebrated_at\s*=\s*(?:now\(\)|[^\s;,)]+)/g) ?? [];
      for (const a of assignments) {
        expect(a, `${file}: ${a}`).toMatch(/celebrated_at\s*=\s*now\(\)/);
      }
    }
  });

  it("the only writer is a stamp-once compare-and-set", () => {
    const withStamp = migrations.filter(([, sql]) =>
      /celebrated_at\s*=\s*now\(\)/.test(sql),
    );
    expect(withStamp.length).toBe(1);
    const [, sql] = withStamp[0];
    expect(sql).toMatch(/where\s+so\.celebrated_at\s+is\s+null/i);
  });

  it("application source mentions celebrated_at only in read-only shapes", () => {
    const roots = ["app", "lib", "components"];
    const offenders: string[] = [];

    const isSafe = (line: string): boolean => {
      const t = line.trim();
      if (/^(\/\/|\*|\/\*)/.test(t)) return true;
      if (/celebrated_at\??:\s*[^,]*\bstring\b/.test(t)) return true;
      if (/[?]?\.\s*celebrated_at\b/.test(t)) return true;
      if (/["'`][^"'`]*\bcelebrated_at\b\s*,[^"'`]*["'`]/.test(t)) return true;
      return false;
    };

    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) walk(full);
        else if (/\.tsx?$/.test(e.name)) {
          const lines = readFileSync(full, "utf8").split("\n");
          lines.forEach((line, i) => {
            if (!/celebrated_at/.test(line)) return;
            if (isSafe(line)) return;
            offenders.push(`${path.relative(ROOT, full)}:${i + 1}: ${line.trim()}`);
          });
        }
      }
    };
    for (const r of roots) walk(path.join(ROOT, r));
    expect(offenders).toEqual([]);
  });

  it("the shape whitelist really does see the column, so it is not vacuous", () => {
    const body = readFileSync(path.join(ROOT, "lib/onboarding/state.ts"), "utf8");
    expect(body).toMatch(/celebrated_at/);
  });
});
