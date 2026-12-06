import { describe, expect, it } from "vitest";

import {
  recordSetupSubmission,
  type MachineDb,
  type MachineDbError,
} from "@/lib/machines/machine-queries";
import { relayRecordResult } from "@/components/machines/machine-first-setup-connected";
import {
  afterOutcome,
  canEditDraft,
  initialSaveState,
  keyForSave,
  outcomeFromRecordResult,
} from "@/lib/machines/save-attempt";

const DROPPED_CONNECTION: MachineDbError = {
  message: "TypeError: fetch failed",
  code: "",
};

const REAL_REFUSAL: MachineDbError = {
  message: "At least one settings group is required.",
  code: "P0001",
};

function dbReturning(error: MachineDbError): MachineDb {
  return {
    rpc: async () => ({ data: null, error }),
    from: () => {
      throw new Error("not used by this path");
    },
  } as unknown as MachineDb;
}

function dbReturningBody(data: unknown): MachineDb {
  return {
    rpc: async () => ({ data, error: null }),
    from: () => {
      throw new Error("not used by this path");
    },
  } as unknown as MachineDb;
}

const INPUT = {
  blockId: "block-1",
  machineId: "dev-1",
  modeKey: "galvanic",
  idempotencyKey: "retry-key-00000001",
  sessionId: "session-1",
  clientId: "client-1",
  groups: [
    {
      groupKey: "g1",
      newGroupRef: null,
      channels: [1],
      readings: [
        {
          stageKey: null,
          fieldKey: "current",
          value: { kind: "value" as const, value: 120 },
          nativeUnit: "µA",
          decimals: 0,
          observationSource: "practitioner-entered" as const,
        },
      ],
    },
  ],
};

async function chain(error: MachineDbError) {
  const queried = await recordSetupSubmission(dbReturning(error), INPUT);
  const asAction = queried.ok
    ? { ok: true as const }
    : {
        ok: false as const,
        code: queried.unresolved ? "unknown" : "rejected",
        error: queried.error,
      };
  const relayed = relayRecordResult(asAction);
  return outcomeFromRecordResult(relayed, INPUT.groups.length);
}

async function chainOfBody(data: unknown) {
  const queried = await recordSetupSubmission(dbReturningBody(data), INPUT);
  const asAction = queried.ok
    ? { ok: true as const }
    : {
        ok: false as const,
        code: queried.unresolved ? "unknown" : "rejected",
        error: queried.error,
      };
  return outcomeFromRecordResult(relayRecordResult(asAction), INPUT.groups.length);
}

describe("a malformed SUCCESS is unresolved, not a refusal", () => {
  for (const [label, body] of [
    ["an empty object", {}],
    ["a null body", null],
    ["a non-object", "ok"],
    ["a wrong-typed submission_id", { submission_id: 42 }],
    ["a body missing only submission_id", { groups: 1, readings: 3 }],
  ] as Array<[string, unknown]>) {
    it(`treats ${label} as UNKNOWN`, async () => {
      expect(await chainOfBody(body)).toEqual({ kind: "unknown" });
    });
  }

  it("so the draft stays frozen and the retry key is KEPT", async () => {
    const key = keyForSave(initialSaveState(), () => "retry-key-00000001");
    const state = afterOutcome(initialSaveState(), key, await chainOfBody({}));
    expect(canEditDraft(state, false), "the draft was left editable").toBe(false);
    expect(state.unresolved).toBe(true);
    expect(
      state.key,
      "the key was released, so a later save would append a duplicate capture",
    ).toBe("retry-key-00000001");
  });

  it("CONTROL: a WELL-FORMED success still succeeds", async () => {
    const out = await chainOfBody({ submission_id: "sub-1", groups: 1, readings: 3 });
    expect(out.kind).toBe("saved");
  });
});

describe("a dropped connection reaches the practitioner as UNKNOWN", () => {
  it("the whole chain ends in the unknown outcome, not a refusal", async () => {
    expect(await chain(DROPPED_CONNECTION)).toEqual({ kind: "unknown" });
  });

  it("and the draft is FROZEN with the retry key preserved", async () => {
    const key = keyForSave(initialSaveState(), () => "retry-key-00000001");
    const state = afterOutcome(initialSaveState(), key, await chain(DROPPED_CONNECTION));

    expect(canEditDraft(state, false), "the draft stayed editable").toBe(false);
    expect(state.unresolved).toBe(true);
    expect(
      state.key,
      "the retry key was released, so the next save would mint a new one",
    ).toBe("retry-key-00000001");
  });

  it("CONTROL: a real database refusal still unfreezes and stays editable", async () => {
    const outcome = await chain(REAL_REFUSAL);
    expect(outcome.kind).toBe("refused");

    const key = keyForSave(initialSaveState(), () => "retry-key-00000001");
    const state = afterOutcome(initialSaveState(), key, outcome);
    expect(
      canEditDraft(state, false),
      "a refusal must leave her able to fix it",
    ).toBe(true);
    expect(state.unresolved).toBe(false);
  });

  it("but a refusal she has NOT yet received still holds the draft", async () => {
    const outcome = await chain(REAL_REFUSAL);
    const key = keyForSave(initialSaveState(), () => "retry-key-00000001");
    const state = afterOutcome(initialSaveState(), key, outcome);
    expect(canEditDraft(state, true)).toBe(false);
  });
});
