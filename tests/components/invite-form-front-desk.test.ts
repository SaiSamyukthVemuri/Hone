import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// HON-44: while Front Desk is off for the studio, the owner's invite form must not offer a receptionist invitation the database will refuse.
// When the state could not be read the option stays offered, and the server's refusal message covers it.

vi.mock("@/app/(app)/settings/team/actions", () => ({ invitePractitionerAction: vi.fn() }));

const { InviteForm } = await import("@/app/(app)/settings/team/InviteForm");

type Props = Parameters<typeof InviteForm>[0];
const render = (props: Props) => renderToStaticMarkup(createElement(InviteForm, props));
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
