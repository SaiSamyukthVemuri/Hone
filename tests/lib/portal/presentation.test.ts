import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultPortalPresentation, formatPortalCopy, parsePortalPresentation, resolvePortalPresentation } from "@/lib/portal/presentation";
import { getPublishedPortalPresentation } from "@/lib/portal/presentation-server";

vi.mock("server-only", () => ({}));
const { admin } = vi.hoisted(() => ({ admin: vi.fn() }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: admin }));

const first = "d6d5e7a0-7ad0-43ca-a19f-27a230fff58d";

afterEach(() => { vi.restoreAllMocks(); admin.mockReset(); });

describe("portal presentation", () => {
  it("resolves only declared placeholders using the correct studio and public contact name", () => {
    expect(formatPortalCopy("{studio} · {owner} · {client}", { studioName: "Studio $&", ownerName: "", clientName: "Lee" }))
      .toBe("Studio $& · Studio $& · Lee");
    expect(formatPortalCopy("Ask {owner}", { studioName: "Second", ownerName: "Dr. Kim", clientName: "Lee" })).toBe("Ask Dr. Kim");
  });
  it("requires the complete, unique overview sections with bounded text and boolean visibility", () => {
    const orig = defaultPortalPresentation();
    const swapped = { ...orig, sections: orig.sections.slice().reverse() };
    expect(parsePortalPresentation(swapped)).toEqual(swapped);
    expect(parsePortalPresentation({ ...orig, sections: [...orig.sections.slice(0, -1), orig.sections[0]] })).toBeNull();
    expect(parsePortalPresentation({ ...orig, sections: orig.sections.slice(1) })).toBeNull();
    expect(parsePortalPresentation({ ...orig, sections: orig.sections.map(s => ({ ...s, visible: "true" })) })).toBeNull();
    expect(parsePortalPresentation({ ...orig, welcomeHeading: " " })).toBeNull();
    expect(parsePortalPresentation({ ...orig, welcomeMessage: "a".repeat(601) })).toBeNull();
  });
  it("shows the new portal when nothing is saved, and classic after the owner's switch, a failed read or unusable copy", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const custom = { ...defaultPortalPresentation(), welcomeHeading: "Welcome back, {client}." };
    expect(resolvePortalPresentation({ kind: "missing" })).toEqual(defaultPortalPresentation());
    expect(resolvePortalPresentation({ kind: "row", published: null, classic: false })).toEqual(defaultPortalPresentation());
    expect(resolvePortalPresentation({ kind: "row", published: custom, classic: false })).toEqual(custom);
    expect(resolvePortalPresentation({ kind: "row", published: null, classic: true })).toBeNull();
    expect(resolvePortalPresentation({ kind: "row", published: custom, classic: true })).toBeNull();
    expect(warn).not.toHaveBeenCalled();
    expect(resolvePortalPresentation({ kind: "row", published: { bad: true }, classic: false })).toBeNull();
    expect(warn).toHaveBeenLastCalledWith("portal_presentation_invalid");
    expect(resolvePortalPresentation({ kind: "failed", code: "42P01" })).toBeNull();
    expect(warn).toHaveBeenLastCalledWith("portal_presentation_read_failed", "42P01");
  });
  it("reads only the published copy and classic switch for the exact studio and rechecks each request", async () => {
    const custom = { ...defaultPortalPresentation(), ownerName: "Rowan" };
    const result = vi.fn().mockResolvedValueOnce({ data: { published: custom, classic: false }, error: null })
      .mockResolvedValueOnce({ data: { published: null, classic: true }, error: null })
      .mockResolvedValueOnce({ data: { published: null, classic: false }, error: null })
      .mockResolvedValueOnce({ data: null, error: null })
      .mockResolvedValueOnce({ data: { published: { bad: true }, classic: false }, error: null })
      .mockResolvedValueOnce({ data: null, error: { code: "42P01" } }).mockRejectedValueOnce(new Error("offline"));
    const query = { from: vi.fn().mockReturnThis(), select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), maybeSingle: result };
    admin.mockReturnValue(query);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await getPublishedPortalPresentation(first)).toEqual(custom);
    expect(await getPublishedPortalPresentation(first)).toBeNull();
    // read ok, nothing saved: the new default
    for (let i = 0; i < 2; i++) expect(await getPublishedPortalPresentation(first)).toEqual(defaultPortalPresentation());
    // unusable copy, a read error, a thrown read: classic
    for (let i = 0; i < 3; i++) expect(await getPublishedPortalPresentation(first)).toBeNull();
    expect(result).toHaveBeenCalledTimes(7);
    expect(warn.mock.calls).toEqual([
      ["portal_presentation_invalid"], ["portal_presentation_read_failed", "42P01"], ["portal_presentation_read_failed", "unknown"],
    ]);
    expect(query.from).toHaveBeenCalledWith("studio_portal_presentations");
    expect(query.select).toHaveBeenCalledWith("published,classic");
    expect(query.eq).toHaveBeenCalledWith("studio_id", first);
  });
});
