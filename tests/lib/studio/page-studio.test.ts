import { describe, expect, it } from "vitest";
import { comparePageStudio, parsePageStudioId, studioSwitchedMessage } from "@/lib/studio/page-studio";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";

describe("comparePageStudio (HON-185)", () => {
  it("allows a save from a page rendered for the session's studio", () => {
    expect(comparePageStudio(A, A)).toEqual({ ok: true });
  });

  it("refuses a save from a page rendered for another studio", () => {
    expect(comparePageStudio(A, B)).toEqual({ ok: false, reason: "studio-switched", pageStudioId: A, sessionStudioId: B });
  });

  it("allows a save that carries no stamp (a form posted without JavaScript)", () => {
    expect(comparePageStudio(null, B)).toEqual({ ok: true });
    expect(comparePageStudio(undefined, B)).toEqual({ ok: true });
    expect(comparePageStudio("", B)).toEqual({ ok: true });
  });

  it("treats a malformed stamp as absent and never trusts it", () => {
    expect(parsePageStudioId("not-a-uuid")).toBeNull();
    expect(parsePageStudioId(`${A},${B}`)).toBeNull();
    expect(comparePageStudio("'; drop table studios; --", B)).toEqual({ ok: true });
  });

  it("compares ids without regard to letter case", () => {
    expect(comparePageStudio(A.toUpperCase(), A)).toEqual({ ok: true });
    expect(comparePageStudio(` ${A} `, A)).toEqual({ ok: true });
  });

  it("names the other studio in the message, or says another studio", () => {
    expect(studioSwitchedMessage("Studio B")).toBe("You switched to Studio B in another tab, so nothing was saved here");
    expect(studioSwitchedMessage(null)).toBe("You switched to another studio in another tab, so nothing was saved here");
  });
});
