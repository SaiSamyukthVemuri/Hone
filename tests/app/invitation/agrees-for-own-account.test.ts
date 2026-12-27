import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/app/(auth)/accept-invitation/actions", () => ({ acceptChosenInvitationAction: vi.fn(), acceptInvitationAction: vi.fn() }));

import { AcceptForm } from "@/app/(auth)/accept-invitation/AcceptForm";

const form = (role: string) => renderToStaticMarkup(createElement(AcceptForm, { studioName: "Example Studio", role }));
const WORDS = "You agree for your own account only. This does not change the studio’s agreement with Hone or what the studio pays.";

describe("joining a studio that exists already", () => {
  it("says that a team member agrees for their own account, and names no price or fee", () => {
    for (const role of ["practitioner", "receptionist"]) {
      expect(form(role)).toContain(WORDS);
      expect(form(role).replace(/<script[\s\S]*?<\/script>|<[^>]+>/g, " ")).not.toMatch(/\$|USD|0\.5%/);
    }
  });
  it("does not say it to an owner, whose agreement is the studio's", () => {
    expect(form("owner")).not.toContain("for your own account only");
  });
});
