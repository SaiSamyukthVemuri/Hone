import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
vi.mock("@/app/(app)/settings/team/actions", () => ({ invitePractitionerAction: vi.fn() }));
const { InviteForm } = await import("@/app/(app)/settings/team/InviteForm");
type Props = Parameters<typeof InviteForm>[0];
// These cases are the per-studio state, so the platform desk (HONE_RECEPTIONIST_DESK_ENABLED, passed by the page as deskEnabled) is on.
// With it off the role is not offered at all: tests/app/settings/team-desk-flag-copy.test.ts.
const render = (props: Props) => renderToStaticMarkup(createElement(InviteForm, { deskEnabled: true, ...props }));
const receptionistOption = (html: string) => html.match(/<option[^>]*value="receptionist"[^>]*>[^<]*<\/option>/)?.[0] ?? null;
describe("InviteForm: the receptionist role follows the studio's Front Desk state", () => {
  it("Front Desk off: the receptionist option is disabled and says why", () => {
    const option = receptionistOption(render({ receptionistInvites: "off" }));
    expect(option).not.toBeNull();
    expect(option).toMatch(/\sdisabled=""/);
    expect(option).toContain("not switched on");
  });
  it("Front Desk on: the receptionist option is offered, with no refusal note", () => {
    const html = render({ receptionistInvites: "available" });
    expect(html).not.toContain("invite-role-desk-note");
    const option = receptionistOption(html);
    expect(option).not.toBeNull();
    expect(option).not.toMatch(/\sdisabled/);
    expect(option).toContain("Receptionist (front desk)");
  });
  it("state unknown (the read failed) fails open: offered, and the server refusal explains any problem", () => {
    for (const html of [render({ receptionistInvites: "unknown" }), render({})]) {
      const option = receptionistOption(html);
      expect(option).not.toBeNull();
      expect(option).not.toMatch(/\sdisabled/);
    }
  });
  it("practitioner and owner stay offered whatever the Front Desk state", () => {
    const html = render({ receptionistInvites: "off" });
    expect(html).toMatch(/<option value="practitioner"(?![^>]*disabled)[^>]*>Practitioner<\/option>/);
    expect(html).toMatch(/<option value="owner"(?![^>]*disabled)[^>]*>Owner<\/option>/);
  });
});
