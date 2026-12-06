import { describe, expect, it } from "vitest";

import {
  FAILED_CLEAR_NOTE,
  FAILED_SET_NOTE,
  initialSelection,
  selectionRequested,
  selectionSettled,
  unusableSelection,
  type SelectionState,
} from "@/lib/machines/selection-state";

const A = "device-a";
const B = "device-b";

function choose(
  prev: SelectionState,
  next: string | null,
  write: Parameters<typeof selectionSettled>[2],
): SelectionState {
  return selectionSettled(selectionRequested(prev, next), next, write);
}

describe("the first render reports the server's value, and nothing more", () => {
  it("a fresh panel with no server value remembers nothing", () => {
    expect(initialSelection(null)).toEqual({
      selected: null,
      persisted: null,
      note: null,
    });
  });

  it("a server-provided default is both selected and stored", () => {
    expect(initialSelection(A)).toEqual({ selected: A, persisted: A, note: null });
  });
});

describe("the optimistic step moves the selection and NOTHING else", () => {
  it("shows the new choice immediately while the stored fact stands still", () => {
    const s = selectionRequested(initialSelection(A), B);
    expect(s.selected).toBe(B);
    expect(s.persisted, "the write has not happened yet").toBe(A);
    expect(s.note).toBeNull();
  });

  it("clears a stale note, so an old failure is not shown against a new choice", () => {
    const failed = choose(initialSelection(A), B, { ok: false });
    expect(failed.note).not.toBeNull();
    expect(selectionRequested(failed, A).note).toBeNull();
  });
});

describe("an acknowledged SUCCESS is the only thing that moves the stored fact", () => {
  it("a successful set stores it", () => {
    expect(choose(initialSelection(null), A, { ok: true })).toEqual({
      selected: A,
      persisted: A,
      note: null,
    });
  });

  it("a successful clear un-stores it", () => {
    expect(choose(initialSelection(A), null, { ok: true })).toEqual({
      selected: null,
      persisted: null,
      note: null,
    });
  });

  it("a successful switch replaces it", () => {
    expect(choose(initialSelection(A), B, { ok: true })).toEqual({
      selected: B,
      persisted: B,
      note: null,
    });
  });
});

describe("a FAILED write leaves the stored fact exactly as it was", () => {
  it("a failed set keeps the selection but stores nothing", () => {
    const s = choose(initialSelection(null), B, { ok: false });
    expect(s.selected, "the choice still applies to this block").toBe(B);
    expect(s.persisted, "but nothing was stored").toBeNull();
    expect(s.note).toBe(FAILED_SET_NOTE);
  });

  it("a failed CLEAR still reports the machine as remembered", () => {
    const s = choose(initialSelection(A), null, { ok: false });
    expect(s.selected).toBeNull();
    expect(s.persisted, "the old default is still there").toBe(A);
    expect(s.note).toBe(FAILED_CLEAR_NOTE);
  });

  it("the failed-clear note SAYS it is still remembered, not that it could not be", () => {
    expect(FAILED_CLEAR_NOTE).toMatch(/still remembered/i);
    expect(FAILED_CLEAR_NOTE).not.toBe(FAILED_SET_NOTE);
  });

  it("a failed switch keeps the PREVIOUS machine stored, not the new one", () => {
    const s = choose(initialSelection(A), B, { ok: false });
    expect(s.selected).toBe(B);
    expect(s.persisted).toBe(A);
  });

  it("the server's own message is preferred over either default", () => {
    const s = choose(initialSelection(null), A, {
      ok: false,
      error: "That machine was retired.",
    });
    expect(s.note).toBe("That machine was retired.");
  });
});

describe("NO PERSISTER is not the same as a successful write", () => {
  it("the selection applies locally and claims nothing stored", () => {
    const s = choose(initialSelection(null), A, null);
    expect(s.selected).toBe(A);
    expect(s.persisted).toBeNull();
    expect(s.note, "there is no failure to report either").toBeNull();
  });

  it("a pre-existing server value is not erased by a local-only change", () => {
    const s = choose(initialSelection(A), B, null);
    expect(s.selected).toBe(B);
    expect(s.persisted).toBe(A);
  });
});

describe("the stored fact only ever changes through an acknowledged write", () => {
  it("across every outcome, `persisted` moves on ok:true and on nothing else", () => {
    const starts: Array<string | null> = [null, A];
    const nexts: Array<string | null> = [null, A, B];
    const writes: Array<Parameters<typeof selectionSettled>[2]> = [
      { ok: true },
      { ok: false },
      { ok: false, error: "nope" },
      null,
    ];
    let acknowledged = 0;
    for (const start of starts) {
      for (const next of nexts) {
        for (const write of writes) {
          const before = initialSelection(start);
          const after = choose(before, next, write);
          expect(after.selected, "the selection always moves").toBe(next);
          if (write?.ok) {
            acknowledged += 1;
            expect(after.persisted).toBe(next);
            expect(after.note).toBeNull();
          } else {
            expect(
              after.persisted,
              `unacknowledged write moved the stored fact: ${JSON.stringify({ start, next, write })}`,
            ).toBe(before.persisted);
            expect(after.note === null).toBe(write === null);
          }
        }
      }
    }
    expect(acknowledged).toBe(starts.length * nexts.length);
  });
});

describe("a STORED machine that cannot be used is stored, not selected", () => {
  const WHY = "Unit 3 was taken out of service. Choose a replacement.";

  it("reports it as stored, because it IS stored", () => {
    const s = unusableSelection(A, WHY);
    expect(s.persisted, "the database really does hold it").toBe(A);
  });

  it("does NOT report it as selected, because nothing may be charted on it", () => {
    expect(unusableSelection(A, WHY).selected).toBeNull();
  });

  it("carries the reason, which is the whole point", () => {
    expect(unusableSelection(A, WHY).note).toBe(WHY);
  });

  it("is not reachable by accident: it differs from both other constructors", () => {
    const u = unusableSelection(A, WHY);
    expect(u).not.toEqual(initialSelection(A));
    expect(u).not.toEqual(initialSelection(null));
  });

  it("CHOOSING A REPLACEMENT clears the note and stores the new machine", () => {
    const after = selectionSettled(
      selectionRequested(unusableSelection(A, WHY), B),
      B,
      { ok: true },
    );
    expect(after).toEqual({ selected: B, persisted: B, note: null });
  });

  it("a FAILED replacement keeps the unusable machine as the stored fact", () => {
    const after = selectionSettled(
      selectionRequested(unusableSelection(A, WHY), B),
      B,
      { ok: false },
    );
    expect(after.selected).toBe(B);
    expect(after.persisted).toBe(A);
    expect(after.note).toBe(FAILED_SET_NOTE);
  });
});
