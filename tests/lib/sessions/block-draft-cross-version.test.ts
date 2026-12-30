// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EMPTY_BLOCK_DRAFT } from "@/lib/sessions/block-draft";
import { endBlockDrafts, enterBlockDraftScope } from "@/lib/sessions/block-draft-scope";
import {
  draftStillCurrent, readBlockDraft, readUnsavedBlockDraft, writeBlockDraft,
} from "@/lib/sessions/block-draft-store";

const key = { scope: "practitioner:studio", clientId: "client", sessionId: "visit", blockId: "area" };
const version = "2026-10-12T09:00:00Z";
const savedAt = "2026-10-12T09:05:00Z";
const fields = { ...EMPTY_BLOCK_DRAFT, comments: "1", probeLotNumber: "8", minutes: "15" };
const chart = [{ version, fields }];

describe("an open chart tab read by a different version of the editor", () => {
  beforeEach(() => enterBlockDraftScope(key.scope));
  afterEach(() => endBlockDrafts());

  it.each([
    ["comments", "001"], ["comments", " 1 "], ["probeLotNumber", "008"],
  ] as const)("preserves the literal %s in an edit based on an unfamiliar revision", (field, value) => {
    const draft = {
      base: ["block:" + version, "pass:first"], noteFormat: "literal" as const,
      machineKind: "none" as const, savedAt, fields: { ...fields, [field]: value },
    };
    expect(writeBlockDraft(key, draft)).toBe(true);
    const offer = readUnsavedBlockDraft(key, chart);
    expect(offer?.fields[field]).toBe(value);
    expect(readBlockDraft(key)?.fields[field]).toBe(value);
    expect(draftStillCurrent(draft, chart)).toBe(false);
  });

  it("keeps a different note when a fresh chart revision has the same numeric value", () => {
    const draft = {
      base: ["earlier"], machineKind: "none" as const, savedAt, fields: { ...fields, comments: "1.00" },
    };
    expect(writeBlockDraft(key, draft)).toBe(true);
    expect(readUnsavedBlockDraft(key, chart)?.fields.comments).toBe("1.00");
    endBlockDrafts();
    expect(sessionStorage.length).toBe(0);
  });

  it("keeps the typed spaces when the only available chart revision has trimmed the note", () => {
    const draft = {
      base: ["earlier"], machineKind: "none" as const, savedAt,
      fields: { ...fields, comments: "  Synthetic note  ", minutes: "05", energyLevel: "12.0" },
    };
    const saved = { ...draft.fields, comments: "Synthetic note", minutes: "5", energyLevel: "12" };
    expect(writeBlockDraft(key, draft)).toBe(true);
    expect(readUnsavedBlockDraft(key, [{ version, fields: saved }])).toEqual(draft);
    expect(draftStillCurrent(draft, chart)).toBe(false);
    expect(readBlockDraft(key)).toEqual(draft);
    expect(readUnsavedBlockDraft(key, [{ version, fields: { ...saved, comments: draft.fields.comments } }])).toBeNull();
    expect(readBlockDraft(key)).toBeNull();
  });

  it("retires the draft when the actual note and the measured minutes are saved", () => {
    const draft = {
      base: ["earlier"], machineKind: "none" as const, savedAt, fields: { ...fields, minutes: "15.0" },
    };
    expect(writeBlockDraft(key, draft)).toBe(true);
    expect(readUnsavedBlockDraft(key, chart)).toBeNull();
    expect(readBlockDraft(key)).toBeNull();
  });
});
