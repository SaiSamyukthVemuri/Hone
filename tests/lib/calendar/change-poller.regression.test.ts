import { describe, expect, it } from "vitest";
import {
  PROBE_INTERVAL_MS,
  initialPollerState,
  nextWakeDelayMs,
  stepPoller,
  type PollerEnv,
  type PollerEvent,
  type PollerState,
} from "@/lib/calendar/change-poller";

// Deterministic regressions for the two poller mutation scenarios that the Tear property tests caught
// and the existing example tests missed (Tear pilot, mutants M16 and M17). Neither is a defect in
// Hone today; these pin the behaviour so a future edit cannot introduce it unnoticed.

const OK: PollerEnv = { visible: true, online: true, dialogOpen: false, editing: false };
const EDITING: PollerEnv = { ...OK, editing: true };
const A = "a".repeat(32);
const B = "b".repeat(32);

function drive(state: PollerState, events: PollerEvent[]) {
  const effects: string[] = [];
  for (const e of events) {
    const step = stepPoller(state, e);
    state = step.state;
    effects.push(...step.effects.map((x) => x.type));
  }
  return { state, effects };
}

describe("change poller regressions", () => {
  it("M16: a change that reverts to the baseline while the user is editing is dropped, not refreshed later", () => {
    let t = PROBE_INTERVAL_MS;
    const probe = (fingerprint: string): PollerEvent[] => [
      { type: "tick", nowMs: t, env: EDITING },
      { type: "probed", nowMs: t, env: EDITING, result: { kind: "ok", fingerprint }, jitter: 0.5 },
    ];
    let { state, effects } = drive(initialPollerState(A, 0), probe(B));
    expect(state.pending).toBe(B);
    expect(effects).not.toContain("refresh");
    t += 2 * PROBE_INTERVAL_MS;
    ({ state, effects } = drive(state, probe(A)));
    expect(state.pending).toBeNull();
    t += 100;
    ({ state, effects } = drive(state, [{ type: "tick", nowMs: t, env: OK }]));
    expect(effects).not.toContain("refresh");
  });

  it("M16 control: a change that is still there when editing stops is refreshed once", () => {
    let t = PROBE_INTERVAL_MS;
    let { state } = drive(initialPollerState(A, 0), [
      { type: "tick", nowMs: t, env: EDITING },
      { type: "probed", nowMs: t, env: EDITING, result: { kind: "ok", fingerprint: B }, jitter: 0.5 },
    ]);
    t += 100;
    const out = drive(state, [{ type: "tick", nowMs: t, env: OK }]);
    state = out.state;
    expect(out.effects.filter((e) => e === "refresh")).toHaveLength(1);
    expect(state.pending).toBeNull();
  });

  it("M17: an overdue probe wakes immediately, never with a negative delay", () => {
    const state = initialPollerState(A, 0);
    expect(nextWakeDelayMs(state, PROBE_INTERVAL_MS + 10_000, OK)).toBe(0);
    expect(nextWakeDelayMs(state, PROBE_INTERVAL_MS, OK)).toBe(0);
    expect(nextWakeDelayMs(state, 0, OK)).toBe(PROBE_INTERVAL_MS);
  });

  it("M17: an overdue end of a loop suspension also wakes with 0", () => {
    const state = { ...initialPollerState(A, 0), suspendedUntilMs: 5_000 };
    expect(nextWakeDelayMs(state, 9_000, OK)).toBe(0);
  });
});
