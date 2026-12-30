import { beforeEach, expect, it, vi } from "vitest";
import { checkClientPersonalNotesAction } from "@/app/(app)/clients/[id]/personal-notes-actions";
import { getClientPersonalNotes } from "@/lib/clients/personal-notes-queries";

vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({ studio: { id: "studio" }, practitioner: { id: "actor" } }),
}));
vi.mock("@/lib/clients/personal-notes-queries", () => ({ getClientPersonalNotes: vi.fn() }));
const read = vi.mocked(getClientPersonalNotes);
const before = { personal_notes: "base", private_warnings: "old" };
const sent = { personal_notes: "next", private_warnings: "edited" };
const scope = { studioId: "studio", practitionerId: "actor", clientId: "client" };
const row = { ...sent, studio_id: "studio", client_id: "client", updated_at: "revision", created_at: "", updated_by_practitioner_id: "actor", id: "row" };

beforeEach(() => { read.mockReset(); });

it("reads only the same staff member's studio and returns no text", async () => {
  for (const change of [{studioId: "other"}, {practitionerId: "other"}]) {
    expect(await checkClientPersonalNotesAction({...scope, ...change}, sent, before)).toBe("unavailable");
  }
  expect(read).not.toHaveBeenCalled();
  read.mockResolvedValue(row);
  expect(await checkClientPersonalNotesAction(scope, sent, before)).toEqual({matched:"revision"});
  expect(read).toHaveBeenCalledWith("studio", "client");
});

it("distinguishes the previous version, conflicting edits and omitted warnings", async () => {
  read.mockResolvedValueOnce({...row, ...before}).mockResolvedValue({...row, private_warnings:"third"});
  expect(await checkClientPersonalNotesAction(scope, sent, before)).toBe("unchanged");
  expect(await checkClientPersonalNotesAction(scope, sent, before)).toBe("conflict");
  expect(await checkClientPersonalNotesAction(scope, {...sent, private_warnings:null}, before)).toEqual({matched:"revision"});
});

it("never treats a missing record as proof of a successful save", async () => {
  read.mockResolvedValue(null);
  const empty = { personal_notes: "", private_warnings: "" };
  expect(await checkClientPersonalNotesAction(scope, empty, before)).toBe("conflict");
  expect(await checkClientPersonalNotesAction(scope, sent, empty)).toBe("unchanged");
});

it("does not enable a retry when the read fails", async () => {
  read.mockRejectedValueOnce(new Error("Failed to load client personal notes: unknown"));
  expect(await checkClientPersonalNotesAction(scope, sent, before)).toBe("unavailable");
});

it("matches browser newlines to multipart line endings without ignoring other edits", async () => {
  read.mockResolvedValue({ ...row, personal_notes: "first\r\nsecond", private_warnings: "a\r\nb" });
  const lines = { personal_notes: "first\nsecond", private_warnings: "a\nb" };
  expect(await checkClientPersonalNotesAction(scope, lines, before)).toEqual({matched:"revision"});
  expect(await checkClientPersonalNotesAction(scope, { ...lines, personal_notes: "first second" }, before)).toBe("conflict");
});
