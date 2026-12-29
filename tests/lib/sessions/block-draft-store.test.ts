// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MAX_STORED_BLOCK_DRAFT_CHARS,
  clearBlockDraft,
  draftStillCurrent,
  editDraftBase,
  markUnconfirmedCreate,
  readBlockDraft,
  readUnsavedBlockDraft,
  writeBlockDraft,
  type BlockDraftKey,
  type StoredBlockDraft,
} from "@/lib/sessions/block-draft-store";
import { endBlockDrafts, enterBlockDraftScope } from "@/lib/sessions/block-draft-scope";
import { EMPTY_BLOCK_DRAFT } from "@/lib/sessions/block-draft";

const A: BlockDraftKey = { scope: "prac-a:studio-1", clientId: "c1", sessionId: "s1", blockId: "b1" };
const TEXT = "Synthetic note about regrowth";
const stored = (over: Partial<StoredBlockDraft> = {}): StoredBlockDraft => ({
  base: ["v1"], savedAt: "2026-12-20T10:00:00.000Z", machineKind: "none", fields: { ...EMPTY_BLOCK_DRAFT, comments: TEXT }, ...over,
});
const onlyKey = () => {
  expect(sessionStorage.length).toBe(1);
  return sessionStorage.key(0)!;
};

beforeEach(() => {
  sessionStorage.clear();
  enterBlockDraftScope(A.scope);
});
afterEach(() => vi.restoreAllMocks());

describe("the tab's settings-block draft store (HON-263)", () => {
  it("gives back exactly what was kept, under its own practitioner, studio, client, session and block", () => {
    expect(writeBlockDraft(A, stored())).toBe(true);
    expect(readBlockDraft(A)).toEqual(stored());
    for (const other of [
      { ...A, clientId: "c2" }, { ...A, sessionId: "s2" }, { ...A, blockId: "b2" }, { ...A, blockId: null },
    ]) expect(readBlockDraft(other), JSON.stringify(other)).toBeNull();
  });

  it("never puts the text in a storage key", () => {
    writeBlockDraft(A, stored());
    expect(onlyKey()).not.toContain("Synthetic");
  });

  it.each(["prac-b:studio-1", "prac-a:studio-2"])("entering %s deletes the first practitioner's text", (scope) => {
    writeBlockDraft(A, stored());
    enterBlockDraftScope(scope);
    expect(sessionStorage.length).toBe(0);
    expect(readBlockDraft({ ...A, scope })).toBeNull();
    enterBlockDraftScope(A.scope);
    expect(readBlockDraft(A)).toBeNull();
  });

  it("a scope that is only a prefix of another does not keep the other's text", () => {
    writeBlockDraft(A, stored());
    enterBlockDraftScope("prac-a:studio-");
    expect(sessionStorage.length).toBe(0);
  });

  it("neither reads nor writes for anyone but the signed-in practitioner", () => {
    writeBlockDraft(A, stored());
    const other = { ...A, scope: "prac-b:studio-1" };
    expect(readBlockDraft(other)).toBeNull();
    expect(writeBlockDraft(other, stored())).toBe(false);
    expect(sessionStorage.length).toBe(1);
  });

  it("sign-out deletes everything it kept, nothing else, and a still-open form cannot write it back", () => {
    sessionStorage.setItem("unrelated", "1");
    writeBlockDraft(A, stored());
    writeBlockDraft({ ...A, blockId: null }, stored());
    endBlockDrafts();
    expect(onlyKey()).toBe("unrelated");
    expect(writeBlockDraft(A, stored())).toBe(false);
    expect(readBlockDraft(A)).toBeNull();
    expect(onlyKey()).toBe("unrelated");
  });

  it.each([
    ["not JSON", "{oops"],
    ["null", "null"],
    ["a string", '"text"'],
    ["no fields", JSON.stringify({ ...stored(), fields: undefined })],
    ["fields as a list", JSON.stringify({ ...stored(), fields: [] })],
    ["a number where text belongs", JSON.stringify({ ...stored(), fields: { ...stored().fields, comments: 4 } })],
    ["an area with no side", JSON.stringify({ ...stored(), fields: { ...stored().fields, areas: [{ area: "Chin" }] } })],
    ["an area that is null", JSON.stringify({ ...stored(), fields: { ...stored().fields, areas: [null] } })],
    ["observations that are not text", JSON.stringify({ ...stored(), fields: { ...stored().fields, observationChips: [{}] } })],
    ["no version", JSON.stringify({ ...stored(), base: undefined })],
    ["an unreadable time", JSON.stringify({ ...stored(), savedAt: "yesterday" })],
    ["an unknown machine kind", JSON.stringify({ ...stored(), machineKind: "other" })],
  ])("drops corrupted storage: %s", (_label, raw) => {
    writeBlockDraft(A, stored());
    sessionStorage.setItem(onlyKey(), raw);
    expect(readBlockDraft(A)).toBeNull();
    expect(sessionStorage.length).toBe(0);
  });

  it("keeps text written before a field existed, and ignores fields it does not know", () => {
    writeBlockDraft(A, stored());
    const fields: Record<string, unknown> = { ...stored().fields, later: "x" };
    delete fields.cautionNote;
    sessionStorage.setItem(onlyKey(), JSON.stringify({ ...stored(), fields }));
    expect(readBlockDraft(A)!.fields).toEqual(stored().fields);
  });

  it("does not keep an oversized draft, and drops the older copy it would have replaced", () => {
    writeBlockDraft(A, stored());
    const huge = stored({ fields: { ...EMPTY_BLOCK_DRAFT, comments: "x".repeat(MAX_STORED_BLOCK_DRAFT_CHARS) } });
    expect(writeBlockDraft(A, huge)).toBe(false);
    expect(sessionStorage.length).toBe(0);
  });

  it("does not read an oversized entry", () => {
    writeBlockDraft(A, stored());
    sessionStorage.setItem(onlyKey(), JSON.stringify(stored()) + " ".repeat(MAX_STORED_BLOCK_DRAFT_CHARS));
    expect(readBlockDraft(A)).toBeNull();
    expect(sessionStorage.length).toBe(0);
  });

  it("a full or blocked store fails quietly and leaves no older copy", () => {
    writeBlockDraft(A, stored());
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("full", "QuotaExceededError"); });
    expect(writeBlockDraft(A, stored())).toBe(false);
    expect(sessionStorage.length).toBe(0);
    vi.spyOn(window, "sessionStorage", "get").mockImplementation(() => { throw new DOMException("blocked", "SecurityError"); });
    expect(writeBlockDraft(A, stored())).toBe(false);
    expect(readBlockDraft(A)).toBeNull();
    expect(() => { clearBlockDraft(A); enterBlockDraftScope(A.scope); endBlockDrafts(); }).not.toThrow();
  });

  it.each([null, "a"])("binds saved-area edits to the exact original first pass %s and block revision", (firstPassId) => {
    const base = editDraftBase("v1", firstPassId);
    const saved = [{ version: "v1", firstPassId }];
    expect(draftStillCurrent({ base }, saved)).toBe(true);
    expect(draftStillCurrent({ base }, [{ version: "v2", firstPassId }])).toBe(false);
    expect(draftStillCurrent({ base }, [{ version: "v1", firstPassId: "b" }])).toBe(false);
    expect(draftStillCurrent({ base }, [{ version: "v1", firstPassId: firstPassId ? null : "a" }])).toBe(false);
    expect(draftStillCurrent({ base: ["v1"] }, saved)).toBe(false);
    expect(draftStillCurrent({ base: [...base, "v1"] }, saved)).toBe(false);
    expect(draftStillCurrent({ base: editDraftBase(null, firstPassId) }, [{ version: "", firstPassId }])).toBe(false);
    expect(draftStillCurrent({ base: editDraftBase("v1", "") }, [{ version: "v1", firstPassId: "" }])).toBe(false);
    expect(base).not.toContain("v1");
  });

  it("only reconciles a matching new literal area for an unconfirmed create of that draft", () => {
    const key = { ...A, blockId: null };
    const draft = stored({ noteFormat: "literal", base: [] });
    const match = [{ version: "created", fields: draft.fields }];
    expect(writeBlockDraft(key, draft)).toBe(true);
    expect(readUnsavedBlockDraft(key, match)).toEqual(draft);
    expect(draftStillCurrent(draft, match)).toBe(false);
    markUnconfirmedCreate(key, draft);
    expect(readUnsavedBlockDraft(key, [{ version: "other", fields: { ...draft.fields, comments: "different" } }])).toEqual({ ...draft, unconfirmedCreate: true });
    expect(readUnsavedBlockDraft(key, match)).toBeNull();
    expect(readBlockDraft(key)).toBeNull();
  });

  it("never marks a newer draft, a discarded draft or a signed-out draft from a late answer", () => {
    const key = { ...A, blockId: null };
    const first = stored({ noteFormat: "literal", base: [] });
    const second = { ...first, savedAt: "2026-12-20T10:01:00.000Z" };
    expect(writeBlockDraft(key, second)).toBe(true);
    markUnconfirmedCreate(key, first);
    expect(readBlockDraft(key)).toEqual(second);
    clearBlockDraft(key);
    markUnconfirmedCreate(key, second);
    expect(sessionStorage.length).toBe(0);
    expect(writeBlockDraft(key, second)).toBe(true);
    endBlockDrafts();
    markUnconfirmedCreate(key, second);
    expect(sessionStorage.length).toBe(0);
  });

  it("keeps the original draft at the size limit or when writing the marker fails", () => {
    const key = { ...A, blockId: null };
    const draft = stored({ noteFormat: "literal", base: [] });
    const room = MAX_STORED_BLOCK_DRAFT_CHARS - JSON.stringify(draft).length;
    const full = { ...draft, fields: { ...draft.fields, comments: TEXT + "a".repeat(room) } };
    expect(writeBlockDraft(key, full)).toBe(true);
    markUnconfirmedCreate(key, full);
    expect(readBlockDraft(key)).toEqual(full);
    expect(writeBlockDraft(key, draft)).toBe(true);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("quota"); });
    markUnconfirmedCreate(key, draft);
    expect(readBlockDraft(key)).toEqual(draft);
  });

  it("does not dismiss a draft merely because a different pass has identical content", () => {
    const edit = stored({ noteFormat: "literal", base: editDraftBase("v1", "a") });
    expect(writeBlockDraft(A, edit)).toBe(true);
    const identical = { version: "v2", fields: edit.fields };
    expect(readUnsavedBlockDraft(A, [{ ...identical, firstPassId: "b" }])).toEqual(edit);
    expect(readUnsavedBlockDraft(A, [{ ...identical, firstPassId: null }])).toEqual(edit);
    expect(readUnsavedBlockDraft(A, [{ ...identical, firstPassId: "a", version: "" }])).toEqual(edit);
    expect(readUnsavedBlockDraft(A, [{ ...identical, firstPassId: "a" }])).toBeNull();
    expect(readBlockDraft(A)).toBeNull();
  });

  it("is current only while nothing was saved since", () => {
    const at = (...versions: string[]) => versions.map((version) => ({ version }));
    expect(draftStillCurrent({ base: ["v1"] }, at("v1"))).toBe(true);
    expect(draftStillCurrent({ base: ["v1"] }, at("v2"))).toBe(false);
    expect(draftStillCurrent({ base: ["a", "b"] }, at("a"))).toBe(true);
    expect(draftStillCurrent({ base: [] }, at("a"))).toBe(false);
  });

  it.each([
    ["comments", "001", "1"],
    ["comments", ` ${TEXT} `, TEXT],
    ["comments", "\nFirst line\nSecond line\n", "First line\nSecond line"],
    ["reactionNotes", "1.0", "1"],
    ["cautionNote", "  Watch  ", "Watch"],
    ["numbingNotes", "001", "1"],
    ["probeLotNumber", "007", "7"],
    ["customAreaDetail", "01", "1"],
  ])("keeps a changed %s value of %j for review when chart text differs", (field, typed, saved) => {
    const draft = stored({ noteFormat: "literal", fields: { ...stored().fields, [field]: typed } });
    expect(writeBlockDraft(A, draft)).toBe(true);
    const changed = { version: "v2", fields: { ...draft.fields, [field]: saved } };
    expect(readUnsavedBlockDraft(A, [changed])).toEqual(draft);
    expect(readBlockDraft(A)).toEqual(draft);
  });

  it("preserves a custom area containing the separator between two different saved areas", () => {
    const draft = stored({ fields: { ...EMPTY_BLOCK_DRAFT,
      areas: [{ area: "Arm:left|Jaw", laterality: "right" }],
    } });
    expect(writeBlockDraft(A, draft)).toBe(true);
    const saved = { ...draft.fields, areas: [
      { area: "Arm", laterality: "left" as const },
      { area: "Jaw", laterality: "right" as const },
    ] };
    expect(readUnsavedBlockDraft(A, [{ version: "v2", fields: saved }])).toEqual(draft);
    expect(readBlockDraft(A)).toEqual(draft);
  });

  it("clears a draft when the same custom areas are saved in another order", () => {
    const draft = stored({ fields: { ...EMPTY_BLOCK_DRAFT, areas: [
      { area: "Arm:left|Jaw", laterality: "right" },
      { area: "Chin", laterality: "midline" },
    ] } });
    expect(writeBlockDraft(A, draft)).toBe(true);
    const saved = { ...draft.fields, areas: [...draft.fields.areas].reverse() };
    expect(readUnsavedBlockDraft(A, [{ version: "v2", fields: saved }])).toBeNull();
    expect(readBlockDraft(A)).toBeNull();
  });

  it("keeps an older draft when only the note's leading zeros differ", () => {
    const draft = stored({ fields: { ...EMPTY_BLOCK_DRAFT, comments: "001" } });
    expect(writeBlockDraft(A, draft)).toBe(true);
    expect(readUnsavedBlockDraft(A, [{ version: "v2", fields: { ...draft.fields, comments: "1" } }])).toEqual(draft);
  });

  it("recognizes exact text and equivalent numeric readings in a newer chart version", () => {
    const typed = { ...EMPTY_BLOCK_DRAFT, comments: ` ${TEXT} `, minutes: "05", energyLevel: "12.0", machineFrequency: "27.12 MHz",
      observationChips: ["B", "A"], areas: [{ area: "Chin", laterality: "left" as const }] };
    const inChart = { ...typed, minutes: "5", energyLevel: "12", primaryArea: "Chin", side: "left", observationChips: ["A", "B"] };
    const keepTyped = () => writeBlockDraft(A, stored({ fields: typed }));
    keepTyped();
    expect(readUnsavedBlockDraft(A, [{ version: "v2", fields: inChart }])).toBeNull();
    expect(sessionStorage.length).toBe(0);
    for (const differs of [{ comments: "other" }, { minutes: "6" }, { machineFrequency: "" }, { observationChips: ["A"] }, { areas: [] }, { cautionNote: "watch" }]) {
      keepTyped();
      expect(readUnsavedBlockDraft(A, [{ version: "v2", fields: { ...inChart, ...differs } }]), JSON.stringify(differs)).not.toBeNull();
    }
    keepTyped();
    expect(readUnsavedBlockDraft(A, [{ version: "v1", fields: inChart }]), "an area that was there before is not this draft").not.toBeNull();
  });
});
