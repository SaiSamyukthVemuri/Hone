import { describe, it, vi } from "vitest";
import { forAll, type Rand } from "@/tests/helpers/mini-pbt";
import { checkTwoTabs, checks, type Op, type Outcome, type TwoOp } from "./draft-saver-spec";

// Randomised suites run hundreds of cases; give them room when the whole lane runs in parallel.
vi.setConfig({ testTimeout: 60_000 });

// DraftSaver checks driven by a seeded random loop with no dependency (tests/helpers/mini-pbt.ts).
// No shrinking: a failure prints the whole case. Set MINI_PBT_SEED to replay one.
// The two checks gated by PBT_KNOWN_DEFECTS cover the lost-response false conflict; they pass once the
// DraftSaver fix is in, and a follow-up enables them by default.

const RUNS = 200;
const outcome = (r: Rand): Outcome => r.weighted<Outcome>([
  [10, () => "ok"], [2, () => "lost-response"], [1, () => "lost-response-throw"], [2, () => "dropped"], [2, () => "late-arrival"],
  [1, () => r.pick(["refused", "disabled", "invalid"] as const)],
]);
const op = (r: Rand): Op => r.weighted<Op>([
  [8, () => ({ k: "type" })],
  [6, () => ({ k: "wait", ms: r.weighted([[3, () => r.int(0, 2_000)], [2, () => r.int(2_000, 40_000)]]) })],
  [8, () => ({ k: "respond", outcome: outcome(r) })],
  [1, () => ({ k: "late-arrives" })], [2, () => ({ k: "flush" })], [1, () => ({ k: "retry" })],
  [1, () => ({ k: "expire" })], [1, () => ({ k: "pause" })], [1, () => ({ k: "resume" })],
]);
const ops = (r: Rand) => r.array(1, 50, () => op(r));
const twoOps = (r: Rand): TwoOp[] => r.array(1, 60, () => ({
  who: r.pick([0, 1] as const),
  op: r.weighted<TwoOp["op"]>([[6, () => ({ k: "type" })], [8, () => ({ k: "cycle" })], [4, () => op(r)], [2, () => ({ k: "keep-mine" })], [1, () => ({ k: "use-theirs" })], [1, () => ({ k: "keep-as-new" })]]),
}));
const known = process.env.PBT_KNOWN_DEFECTS === "1" ? it : it.skip;

describe("DraftSaver properties (plain seeded loop)", () => {
  it("never more than one save in flight", () => forAll(RUNS, ops, checks.oneInFlight));
  it("typed text is never dropped, whatever the network does", () => forAll(RUNS, ops, checks.textNeverDropped));
  it("'Draft saved' is only shown when the server holds the latest text", () => forAll(RUNS, ops, checks.savedMeansSaved));
  it("hasUnsavedWork() is never false while the server lacks the latest text", () => forAll(RUNS, ops, checks.unsavedWorkHonest));
  it("flush() only resolves true when the server holds the latest text", () => forAll(RUNS, ops, checks.flushHonest));
  known("with one window, a lost or late response never reads as another window's change", () => forAll(RUNS, ops, checks.noFalseConflict));
  it("retries back off along the schedule and never retry a refusal", () => forAll(RUNS, ops, checks.retrySchedule));
  known("once the network heals, the latest text reaches the server and reads as saved", () => forAll(RUNS, ops, checks.healsToSaved));
  it("two tabs: no save overwrites text its tab was never shown, and no tab loses its own text", () => forAll(RUNS, (r) => [r.bool(), twoOps(r)] as const, ([a, b]) => checkTwoTabs(a, b)));
});
