import { readFileSync } from "node:fs";
import nodePath from "node:path";

import { describe, expect, it } from "vitest";

import {
  REFUSED_NOTE,
  REUSED_NOTE,
  SAVED_NOTE,
  UNKNOWN_NOTE,
  afterDraftChanged,
  afterOutcome,
  afterRecordAnother,
  canEditDraft,
  canSubmit,
  initialSaveState,
  keyForSave,
  type SaveState,
} from "@/lib/machines/save-attempt";

const mint = (name: string) => () => name;

function attempt(
  state: SaveState,
  outcome: Parameters<typeof afterOutcome>[2],
  key = keyForSave(state, mint("k1")),
): SaveState {
  return afterOutcome(state, key, outcome);
}

describe("a fresh save", () => {
  it("has no key until one is needed", () => {
    expect(initialSaveState().key).toBeNull();
  });

  it("mints one at the first attempt", () => {
    expect(keyForSave(initialSaveState(), mint("minted"))).toBe("minted");
  });

  it("can be submitted and edited", () => {
    const s = initialSaveState();
    expect(canSubmit(s)).toBe(true);
    expect(canEditDraft(s, false)).toBe(true);
  });

  it("but NOT while its own request is in flight", () => {
    expect(canEditDraft(initialSaveState(), true)).toBe(false);
  });
});

describe("a save that is ACKNOWLEDGED", () => {
  const saved = attempt(initialSaveState(), {
    kind: "saved",
    groups: 2,
    readings: 6,
    reused: false,
  });

  it("closes the save, so the next one mints a new key", () => {
    expect(saved.key).toBeNull();
    expect(keyForSave(saved, mint("k2"))).toBe("k2");
  });

  it("counts the captures the DATABASE reported, not the groups sent", () => {
    expect(saved.captures).toBe(2);
  });

  it("says so", () => {
    expect(saved.message).toBe(SAVED_NOTE);
    expect(saved.recorded).toBe(true);
    expect(saved.unresolved).toBe(false);
  });

  it("does NOT hold the surrounding form, which protects a KEY it no longer has", () => {
    expect(canEditDraft(saved, false), "the entry's own fields").toBe(false);
    const transportHold = false || saved.unresolved;
    expect(transportHold, "an acknowledged save held the host's controls").toBe(
      false,
    );
  });

  it("refuses another save of the same draft", () => {
    expect(canSubmit(saved)).toBe(false);
    expect(canEditDraft(saved, false)).toBe(false);
  });
});

describe("a save REFUSED by the command", () => {
  const refused = attempt(initialSaveState(), {
    kind: "refused",
    error: "Channel 2 is claimed by more than one settings group.",
  });

  it("reports the command's own sentence, not a generic one", () => {
    expect(refused.message).toMatch(/Channel 2 is claimed/);
  });

  it("records nothing", () => {
    expect(refused.recorded).toBe(false);
    expect(refused.captures).toBe(0);
  });

  it("keeps the key, so an unchanged retry is the same save", () => {
    expect(refused.key).toBe("k1");
    expect(keyForSave(refused, mint("DIFFERENT"))).toBe("k1");
  });

  it("lets her fix it: a draft change drops the key and the message", () => {
    const edited = afterDraftChanged(refused);
    expect(edited.key).toBeNull();
    expect(edited.message).toBeNull();
    expect(keyForSave(edited, mint("k2"))).toBe("k2");
  });

  it("falls back to a sentence when the command gave none", () => {
    expect(attempt(initialSaveState(), { kind: "refused" }).message).toBe(
      REFUSED_NOTE,
    );
  });
});

describe("a save whose outcome is UNKNOWN", () => {
  const unknown = attempt(initialSaveState(), { kind: "unknown" });

  it("is never reported as recorded", () => {
    expect(unknown.recorded).toBe(false);
    expect(unknown.captures).toBe(0);
    expect(unknown.message).not.toBe(SAVED_NOTE);
  });

  it("is never reported as failed either", () => {
    expect(unknown.message).toBe(UNKNOWN_NOTE);
    expect(unknown.message).toMatch(/not\s+known/i);
    expect(unknown.unresolved).toBe(true);
  });

  it("KEEPS the key, which is what makes the retry safe", () => {
    expect(unknown.key).toBe("k1");
    expect(keyForSave(unknown, mint("NEW"))).toBe("k1");
  });

  it("OFFERS the retry rather than sending her to reload the chart", () => {
    expect(canSubmit(unknown)).toBe(true);
    expect(unknown.message).toMatch(/again/i);
  });

  it("holds the draft, because editing it would mint a new key", () => {
    expect(canEditDraft(unknown, false)).toBe(false);
    expect(afterDraftChanged(unknown)).toBe(unknown);
  });

  it("settles when the retry succeeds, reporting that nothing was duplicated", () => {
    const settled = afterOutcome(unknown, unknown.key!, {
      kind: "saved",
      groups: 2,
      readings: 5,
      reused: true,
    });
    expect(settled.recorded).toBe(true);
    expect(settled.unresolved).toBe(false);
    expect(settled.message).toBe(REUSED_NOTE);
    expect(settled.message).toMatch(/nothing was recorded twice/i);
    expect(settled.captures).toBe(2);
    expect(settled.key).toBeNull();
  });

  it("settles when the retry writes for the first time", () => {
    const settled = afterOutcome(unknown, unknown.key!, {
      kind: "saved",
      groups: 1,
      readings: 3,
      reused: false,
    });
    expect(settled.message).toBe(SAVED_NOTE);
    expect(settled.captures).toBe(1);
  });
});

describe("recording a deliberate SECOND capture", () => {
  const saved = attempt(initialSaveState(), {
    kind: "saved",
    groups: 1,
    readings: 3,
    reused: false,
  });
  const again = afterRecordAnother(saved);

  it("starts a new save with no key", () => {
    expect(again.key).toBeNull();
    expect(again.recorded).toBe(false);
    expect(again.message).toBeNull();
    expect(canSubmit(again)).toBe(true);
    expect(canEditDraft(again, false)).toBe(true);
  });

  it("and is held again the moment the NEXT request is in flight", () => {
    expect(canEditDraft(again, true)).toBe(false);
  });

  it("KEEPS the capture count, which belongs to the treatment", () => {
    expect(again.captures).toBe(1);
  });

  it("mints a DIFFERENT key, so the new capture is not absorbed", () => {
    const key = keyForSave(again, mint("k2"));
    expect(key).toBe("k2");
    expect(key).not.toBe("k1");
  });
});

describe("the key's identity rules, stated as a pair", () => {
  it("a retry of the SAME save reuses the key", () => {
    const refused = attempt(initialSaveState(), { kind: "refused" });
    expect(keyForSave(refused, mint("x"))).toBe(
      keyForSave(refused, mint("y")),
    );
  });

  it("a DIFFERENT save gets a different key", () => {
    const refused = attempt(initialSaveState(), { kind: "refused" });
    const edited = afterDraftChanged(refused);
    expect(keyForSave(edited, mint("k2"))).not.toBe(refused.key);
  });
});

describe("afterDraftChanged leaves an untouched state alone", () => {
  it("returns the same object when there is nothing to clear", () => {
    const fresh = initialSaveState();
    expect(afterDraftChanged(fresh)).toBe(fresh);
  });
});

describe("an unresolved attempt survives a refused retry", () => {
  const lost = attempt(initialSaveState(), { kind: "unknown" });

  it("the starting state really is unresolved and holding its key", () => {
    expect(lost.unresolved).toBe(true);
    expect(lost.key).toBe("k1");
  });

  it("STAYS unresolved when the retry is refused before the RPC", () => {
    const refusedRetry = attempt(lost, {
      kind: "refused",
      error: "Your access to this studio has changed, so nothing was saved.",
    });
    expect(
      refusedRetry.unresolved,
      "a refusal answered a question it cannot answer: whether the ORIGINAL committed",
    ).toBe(true);
  });

  it("and KEEPS the key across that refusal", () => {
    const refusedRetry = attempt(lost, { kind: "refused", error: "nope" });
    expect(refusedRetry.key).toBe("k1");
    expect(
      afterDraftChanged(refusedRetry).key,
      "an edit dropped the retained key, so the next save appends a second capture",
    ).toBe("k1");
    expect(keyForSave(afterDraftChanged(refusedRetry), mint("FRESH"))).toBe("k1");
  });

  it("and the draft stays HELD, so she cannot edit her way into a duplicate", () => {
    const refusedRetry = attempt(lost, { kind: "refused", error: "nope" });
    expect(canEditDraft(refusedRetry, false)).toBe(false);
  });

  it("but the refusal's MESSAGE is still surfaced", () => {
    const refusedRetry = attempt(lost, {
      kind: "refused",
      error: "Choose which studio you are working in before saving.",
    });
    expect(refusedRetry.message).toMatch(/Choose which studio/);
  });

  it("and Save is still offered, because the retry is the way out", () => {
    const refusedRetry = attempt(lost, { kind: "refused", error: "nope" });
    expect(canSubmit(refusedRetry)).toBe(true);
  });

  it("ACCESS RESTORED: the retry under the SAME key is absorbed as ONE capture", () => {
    const refusedRetry = attempt(lost, { kind: "refused", error: "nope" });
    const absorbed = attempt(refusedRetry, {
      kind: "saved",
      groups: 1,
      readings: 3,
      reused: true,
    });
    expect(absorbed.unresolved).toBe(false);
    expect(absorbed.recorded).toBe(true);
    expect(absorbed.key).toBeNull();
    expect(
      absorbed.captures,
      "the absorbed retry counted a SECOND capture for one save",
    ).toBe(1);
    expect(absorbed.message).toBe(REUSED_NOTE);
  });

  it("CONTROL: a FRESH draft refused is still DEFINITIVE, exactly as round 6 made it", () => {
    const refused = attempt(initialSaveState(), {
      kind: "refused",
      error: "Nothing to save.",
    });
    expect(refused.unresolved).toBe(false);
    expect(canEditDraft(refused, false)).toBe(true);
    expect(afterDraftChanged(refused).key).toBeNull();
  });
});

describe("THE LAW: `unresolved` is monotonic except under `saved`", () => {
  const OUTCOMES = [
    { label: "refused", outcome: { kind: "refused" as const, error: "x" }, clears: false },
    { label: "unknown", outcome: { kind: "unknown" as const }, clears: false },
    {
      label: "saved",
      outcome: { kind: "saved" as const, groups: 1, readings: 1, reused: false },
      clears: true,
    },
  ];

  it("covers every kind the union admits", () => {
    const kinds: Array<"saved" | "refused" | "unknown"> = [
      "saved",
      "refused",
      "unknown",
    ];
    expect(OUTCOMES.map((o) => o.label).sort()).toEqual([...kinds].sort());
  });

  it("no outcome but `saved` may take unresolved TRUE to false", () => {
    const lost = attempt(initialSaveState(), { kind: "unknown" });
    expect(lost.unresolved).toBe(true);
    for (const { label, outcome, clears } of OUTCOMES) {
      const next = attempt(lost, outcome);
      expect(
        next.unresolved,
        `${label} ${clears ? "failed to clear" : "CLEARED"} an earlier attempt's doubt`,
      ).toBe(!clears);
    }
  });

  it("and none of them INVENTS doubt from a settled state", () => {
    const fresh = initialSaveState();
    expect(attempt(fresh, { kind: "refused", error: "x" }).unresolved).toBe(false);
    expect(
      attempt(fresh, { kind: "saved", groups: 1, readings: 1, reused: false })
        .unresolved,
    ).toBe(false);
    expect(attempt(fresh, { kind: "unknown" }).unresolved).toBe(true);
  });
});

describe("the create path's `saveUnresolved` is monotonic too", () => {
  const FORM =
    "app/(app)/clients/[id]/sessions/[sessionId]/block-setup-form.tsx";
  const code = readFileSync(nodePath.resolve(__dirname, "../../..", FORM), "utf8")
    .replace(/\/\/[^\n]*/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "");

  const call = code.indexOf("createTreatmentAreaWithEntryAction({");
  const from = call === -1 ? -1 : code.indexOf("if (!res.ok) {", call);
  const branch = from === -1 ? "" : code.slice(from, code.indexOf("setPendingSaveKey(null)", from));

  const editCall = code.indexOf("updateTreatmentAreaWithEntryAction({");
  const editFrom =
    editCall === -1 ? -1 : code.indexOf("if (!res.ok) {", editCall);

  it("ANTI-VACUITY: the slice is the CREATE branch, and not the edit one", () => {
    expect(call, "the create call was not found").toBeGreaterThan(-1);
    expect(from, "the create refusal branch was not found").toBeGreaterThan(-1);
    expect(editFrom, "the edit call's branch was not found").toBeGreaterThan(-1);
    expect(
      from,
      "the slice landed on the edit path's branch, which is the mistake this guard made once",
    ).not.toBe(editFrom);
    expect(from).toBeGreaterThan(call);
    expect(branch).toMatch(/setError\(res\.error\)/);
    expect(branch).toMatch(/unresolved/);
    expect(branch.length).toBeGreaterThan(20);
    expect(branch.length).toBeLessThan(900);
  });

  it("the refusal branch SETS the flag, guarded by the result's own field", () => {
    expect(branch).toMatch(/res\.unresolved\)\s*\{[\s\S]*?setSaveUnresolved\(true\)/);
    expect(branch).toMatch(/createAttemptRef\.current\.unresolved\) \{[\s\S]*?setSaveUnresolved\(true\)/);
  });

  it("and NEVER clears it", () => {
    expect(
      branch,
      "a refusal clears the initial save's doubt, so an edit drops the retry key and the next save duplicates the area",
    ).not.toMatch(/setSaveUnresolved\(false\)/);
  });

  it("only the SUCCESS path clears it, and exactly once", () => {
    const clears = code.match(/setSaveUnresolved\(false\)/g) ?? [];
    expect(clears).toHaveLength(1);
    const at = code.indexOf("setSaveUnresolved(false)");
    expect(
      at,
      "the clearing call moved INTO the refusal branch",
    ).toBeGreaterThan(code.indexOf("return;", from));
    expect(code.slice(at - 200, at)).toMatch(/setPendingSaveKey\(null\)/);
  });

  it("and an edit cannot drop the key while the flag stands", () => {
    expect(code).toMatch(
      /if \(!saveUnresolved[^)]*\) setPendingSaveKey\(null\)/,
    );
  });
});
