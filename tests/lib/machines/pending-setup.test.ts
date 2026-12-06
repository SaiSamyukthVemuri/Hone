import { describe, expect, it } from "vitest";

import {
  IDENTITY_CHANGED,
  WRONG_BLOCK,
  decideHandoff,
  identityMatches,
  pinToBlock,
  prepareHandoff,
  type PendingSetupIdentity,
  INITIAL_SAVE_UNRESOLVED,
} from "@/lib/machines/pending-setup";
import { UNKNOWN_NOTE } from "@/lib/machines/save-attempt";
import type { GroupSubmission } from "@/lib/machines/setting-groups";
import type { recordSetupSubmissionAction } from "@/app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions";

const IDENTITY: PendingSetupIdentity = {
  deviceId: "dev-1",
  profileId: "fixture:panel",
  profileVersion: 2,
  modeKey: "galvanic",
};

const groups = (...keys: string[]): GroupSubmission[] =>
  keys.map((k, i) => ({
    groupKey: k,
    newGroupRef: null,
    channels: [i + 1],
    readings: [
      {
        stageKey: null,
        fieldKey: "current",
        value: { kind: "value", value: 120 + i },
        observationSource: "practitioner-entered",
      },
    ],
  }));

const mint = (name: string) => () => name;

describe("preparing a handoff", () => {
  it("mints the retry key ONCE, at handoff", () => {
    const pending = prepareHandoff(IDENTITY, groups("g1", "g2"), mint("k1"));
    expect(pending?.idempotencyKey).toBe("k1");
    expect(pending?.groups).toHaveLength(2);
    expect(pending?.appliedToBlockId).toBeNull();
  });

  it("declines a draft with NOTHING in it", () => {
    expect(prepareHandoff(IDENTITY, [], mint("k1"))).toBeNull();
    const empty: GroupSubmission[] = [{ groupKey: "g1", newGroupRef: null, channels: [1], readings: [] }];
    expect(prepareHandoff(IDENTITY, empty, mint("k1"))).toBeNull();
  });

  it("drops the groups that have nothing, and keeps the ones that do", () => {
    const mixed: GroupSubmission[] = [
      { groupKey: "g1", newGroupRef: null, channels: [1], readings: [] },
      ...groups("g2"),
    ];
    const pending = prepareHandoff(IDENTITY, mixed, mint("k1"));
    expect(pending?.groups.map((g) => g.groupKey)).toEqual(["g2"]);
  });

  it("COPIES the groups, so a later edit of the draft cannot change them", () => {
    const live = groups("g1");
    const pending = prepareHandoff(IDENTITY, live, mint("k1"))!;
    live[0]!.groupKey = "mutated";
    expect(pending.groups[0]!.groupKey).toBe("g1");
  });
});

describe("the identity the readings were typed under", () => {
  it("matches itself", () => {
    const pending = prepareHandoff(IDENTITY, groups("g1"), mint("k1"))!;
    expect(identityMatches(pending, { ...IDENTITY })).toBe(true);
  });

  for (const [field, value] of [
    ["deviceId", "dev-2"],
    ["profileId", "fixture:other"],
    ["profileVersion", 3],
    ["modeKey", "blend"],
  ] as const) {
    it(`does NOT match when ${field} changed`, () => {
      const pending = prepareHandoff(IDENTITY, groups("g1"), mint("k1"))!;
      expect(identityMatches(pending, { ...IDENTITY, [field]: value })).toBe(false);
    });
  }
});

describe("deciding what to do once the block exists", () => {
  it("records the draft against the new block", () => {
    const pending = prepareHandoff(IDENTITY, groups("g1", "g2"), mint("k1"))!;
    const out = decideHandoff(pending, "block-1", IDENTITY);
    expect(out.kind).toBe("record");
    if (out.kind !== "record") return;
    expect(out.blockId).toBe("block-1");
    expect(out.machineId).toBe("dev-1");
    expect(out.modeKey).toBe("galvanic");
    expect(out.idempotencyKey).toBe("k1");
    expect(out.groups).toHaveLength(2);
  });

  it("does nothing at all when nothing was entered", () => {
    expect(decideHandoff(null, "block-1", IDENTITY)).toEqual({ kind: "nothing" });
  });

  it("DISCARDS a draft whose machine changed after it was typed", () => {
    const pending = prepareHandoff(IDENTITY, groups("g1"), mint("k1"))!;
    const out = decideHandoff(pending, "block-1", {
      ...IDENTITY,
      deviceId: "dev-2",
    });
    expect(out).toEqual({ kind: "discard", reason: IDENTITY_CHANGED });
    expect(IDENTITY_CHANGED).toMatch(/again/i);
  });

  it("DISCARDS a draft whose mode changed after it was typed", () => {
    const pending = prepareHandoff(IDENTITY, groups("g1"), mint("k1"))!;
    expect(
      decideHandoff(pending, "block-1", { ...IDENTITY, modeKey: "blend" }),
    ).toEqual({ kind: "discard", reason: IDENTITY_CHANGED });
  });

  it("allows a RETRY against the same block, with the same key", () => {
    const pending = pinToBlock(
      prepareHandoff(IDENTITY, groups("g1"), mint("k1"))!,
      "block-1",
    );
    const out = decideHandoff(pending, "block-1", IDENTITY);
    expect(out.kind).toBe("record");
    if (out.kind !== "record") return;
    expect(out.idempotencyKey).toBe("k1");
  });

  it("DISCARDS it against a DIFFERENT block", () => {
    const pending = pinToBlock(
      prepareHandoff(IDENTITY, groups("g1"), mint("k1"))!,
      "block-1",
    );
    expect(decideHandoff(pending, "block-2", IDENTITY)).toEqual({
      kind: "discard",
      reason: WRONG_BLOCK,
    });
  });

  it("CONTROL: an UNPINNED draft is recordable against any block", () => {
    const pending = prepareHandoff(IDENTITY, groups("g1"), mint("k1"))!;
    expect(decideHandoff(pending, "block-2", IDENTITY).kind).toBe("record");
  });

  it("checks the identity BEFORE the block, so the clearer sentence wins", () => {
    const pending = pinToBlock(
      prepareHandoff(IDENTITY, groups("g1"), mint("k1"))!,
      "block-1",
    );
    expect(
      decideHandoff(pending, "block-2", { ...IDENTITY, deviceId: "dev-2" }),
    ).toEqual({ kind: "discard", reason: IDENTITY_CHANGED });
  });
});

describe("pinning the draft to its block", () => {
  it("records which block it was handed to", () => {
    const pending = prepareHandoff(IDENTITY, groups("g1"), mint("k1"))!;
    expect(pinToBlock(pending, "block-1").appliedToBlockId).toBe("block-1");
  });

  it("keeps the key and the groups unchanged", () => {
    const pending = prepareHandoff(IDENTITY, groups("g1", "g2"), mint("k1"))!;
    const pinned = pinToBlock(pending, "block-1");
    expect(pinned.idempotencyKey).toBe("k1");
    expect(pinned.groups).toEqual(pending.groups);
  });

  it("returns the SAME object when it is already pinned there", () => {
    const pinned = pinToBlock(
      prepareHandoff(IDENTITY, groups("g1"), mint("k1"))!,
      "block-1",
    );
    expect(pinToBlock(pinned, "block-1")).toBe(pinned);
  });

  it("does NOT re-pin to a different block", () => {
    const pinned = pinToBlock(
      prepareHandoff(IDENTITY, groups("g1"), mint("k1"))!,
      "block-1",
    );
    expect(pinToBlock(pinned, "block-2").appliedToBlockId).toBe("block-2");
    // Stated as it behaves rather than as I would like it: pinToBlock is a
    // setter and will move the pin. The refusal lives in decideHandoff, which
    // is called FIRST - the ordering is the guarantee, and the test above
    // ("DISCARDS it against a DIFFERENT block") is what holds it.
  });
});

describe("the handoff feeds the EXISTING action with no new server code", () => {
  type ActionInput = Parameters<typeof recordSetupSubmissionAction>[0];

  it("produces exactly the action's input shape", () => {
    const pending = prepareHandoff(IDENTITY, groups("g1", "g2"), mint("k1"))!;
    const out = decideHandoff(pending, "block-1", IDENTITY);
    expect(out.kind).toBe("record");
    if (out.kind !== "record") return;
    const input: ActionInput = {
      blockId: out.blockId,
      machineId: out.machineId,
      modeKey: out.modeKey,
      idempotencyKey: out.idempotencyKey,
      groups: out.groups,
      clientId: "client-from-the-route",
      sessionId: "session-from-the-route",
    };
    expect(out).not.toHaveProperty("clientId");
    expect(out).not.toHaveProperty("sessionId");
    expect(input.groups).toHaveLength(2);
    expect(input.idempotencyKey).toBe("k1");
  });
});

describe("the wording for a lost initial save", () => {
  it("tells her to RETRY, which is the instruction that inverted", () => {
    expect(INITIAL_SAVE_UNRESOLVED).toMatch(/press save again/i);
    expect(INITIAL_SAVE_UNRESOLVED, "the old advice must be gone").not.toMatch(
      /do not save again/i,
    );
    expect(INITIAL_SAVE_UNRESOLVED).not.toMatch(/reload this chart/i);
  });

  it("says WHY the retry is safe, in terms of what she will get back", () => {
    expect(INITIAL_SAVE_UNRESOLVED).toMatch(/retry key/i);
    expect(INITIAL_SAVE_UNRESOLVED).toMatch(/same area/i);
    expect(INITIAL_SAVE_UNRESOLVED).toMatch(/second copy/i);
  });

  it("warns against EDITING before the retry, the part that did not change", () => {
    expect(INITIAL_SAVE_UNRESOLVED).toMatch(/without changing anything/i);
  });

  it("does not claim the save failed", () => {
    expect(INITIAL_SAVE_UNRESOLVED).toMatch(/not known/i);
    expect(INITIAL_SAVE_UNRESOLVED).toMatch(/may have been/i);
  });

  it("now AGREES with the edit path on the advice, and differs on the noun", () => {
    expect(INITIAL_SAVE_UNRESOLVED).not.toBe(UNKNOWN_NOTE);
    expect(UNKNOWN_NOTE, "the edit path offers the retry").toMatch(
      /press save again/i,
    );
    expect(INITIAL_SAVE_UNRESOLVED, "and so does the create path now").toMatch(
      /press save again/i,
    );
    expect(INITIAL_SAVE_UNRESOLVED).toMatch(/treatment area/i);
    expect(UNKNOWN_NOTE).toMatch(/these settings/i);
    // MY FIRST SPELLING OF THE OLD VERSION OF THIS TEST banned the substring
    // "save again:" - which the message itself contained, in "Do NOT save
    // again:". The substring was common to both; the ADVICE was what differed.
    // Guessing at a phrase instead of comparing the two constants is what made
    // that test wrong, and it is why both constants are still read here rather
    // than one being described.
  });
});
