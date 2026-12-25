import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { RoleAccessPreview } from "@/components/team/role-access-preview";
import { roleAccessByRole, type LiveAccess } from "@/lib/team/role-access";

const gates = (on: boolean) => ({ clientBilling: on, moneyReports: on, blockTime: on, ownHours: on, studioSettings: on, team: on, studioDownload: on });
const live = (over: Partial<LiveAccess> = {}): LiveAccess => ({
  deskOpen: true,
  gates: { owner: gates(true), practitioner: gates(false) },
  settingsPages: { owner: ["Profile", "Team"], practitioner: ["Profile"] },
  ...over,
});
const render = (access: Parameters<typeof RoleAccessPreview>[0]["access"]) => renderToStaticMarkup(createElement(RoleAccessPreview, { access }));
const areaLevels = (html: string) => Object.fromEntries([...html.matchAll(/data-area="([^"]+)" data-level="([^"]+)"/g)].map(([, id, level]) => [id, level]));

describe("role access preview", () => {
  it("names the seven areas an owner asks about, in order", () => {
    const html = render(roleAccessByRole(live()).owner);
    expect([...html.matchAll(/data-area="[^"]+"[^>]*>.*?<span[^>]*>([^<]+)<\/span>/g)].map((match) => match[1])).toEqual([
      "Scheduling", "Client contact information", "Clinical records", "Photographs", "Payments", "Financial reports", "Settings",
    ]);
  });

  it("gives each role its own answer", () => {
    const by = roleAccessByRole(live());
    expect(new Set(Object.values(areaLevels(render(by.owner))))).toEqual(new Set(["yes"]));
    expect(areaLevels(render(by.practitioner))).toEqual({ scheduling: "some", clients: "some", clinical: "some", photos: "yes", payments: "no", reports: "no", settings: "some" });
    expect(areaLevels(render(by.receptionist))).toEqual({ scheduling: "some", clients: "some", clinical: "no", photos: "no", payments: "no", reports: "no", settings: "no" });
  });

  it("warns that an owner cannot be removed", () => {
    expect(render(roleAccessByRole(live()).owner)).toContain("An owner cannot be removed on this page.");
  });

  it("says a receptionist sees nothing while the front desk is off, and never shows a yes", () => {
    const html = render(roleAccessByRole(live({ deskOpen: false })).receptionist);
    expect(html).toContain("The front desk is not switched on");
    expect(html).not.toContain('data-level="yes"');
    expect(html).not.toContain('data-level="some"');
  });

  it("follows the real checks: if one opens to practitioners, the preview changes with it", () => {
    const html = render(roleAccessByRole(live({ gates: { owner: gates(true), practitioner: { ...gates(false), clientBilling: true } } })).practitioner);
    expect(html).toMatch(/data-item="payments-history" data-level="yes"/);
    expect(areaLevels(html).payments).toBe("some");
  });

  it("says so plainly when the answer could not be worked out, instead of showing no access", () => {
    const html = render(null);
    expect(html).toContain("We could not work out what this role can see.");
    expect(html).not.toContain("No access");
  });

  it("puts every level in words, not only in color, and announces the summary", () => {
    const html = render(roleAccessByRole(live()).practitioner);
    for (const word of ["Full access", "Some access", "No access", "Limited"]) expect(html).toContain(word);
    expect(html).toMatch(/<p role="status"/);
    for (const dash of [8211, 8212]) expect(html).not.toContain(String.fromCharCode(dash));
  });
});
