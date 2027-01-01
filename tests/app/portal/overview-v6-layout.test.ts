import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { PortalOverview, type OverviewProps } from "@/app/portal/PortalOverview";
import { defaultPortalPresentation } from "@/lib/portal/presentation";

function render(over: Partial<OverviewProps> = {}) {
  const props: OverviewProps = {
    presentation: defaultPortalPresentation(), studioName: "Sample Studio", firstName: "Sam",
    timezone: "America/Toronto", upcoming: [], formsDue: 0, unreadCount: 0, hasTasks: false,
    hasPayment: false, canBook: true, hasCare: false, signedFormsCount: 3, intakeStatus: "complete", ...over,
  };
  return renderToStaticMarkup(createElement(PortalOverview, props));
}

describe("V6 'Before your visit' list", () => {
  it("lists each task as an icon row with a status tag", () => {
    const html = render();
    expect(html).toContain("Up to date");
    expect(html).toMatch(/data-task="intake"[\s\S]*<svg/);
    expect(html).toMatch(/data-task="forms"[\s\S]*3 completed forms/);
  });

  it("says action is needed and keeps the Review forms link when forms are due", () => {
    const html = render({ formsDue: 2, hasTasks: true, intakeStatus: "outstanding" });
    expect(html).toContain("Action needed");
    expect(html).toContain("2 forms to complete");
    expect(html).toMatch(/<a[^>]*>Review forms/);
  });

  it("keeps outstanding card setup actionable after forms and intake are complete", () => {
    const html = render({ hasTasks: true, hasCardTask: true });
    expect(html).toContain("Action needed");
    expect(html).not.toContain("Up to date");
    expect(html).toMatch(/data-task="card"[\s\S]*href="\/portal\?view=records#portal-tasks"/);
  });

  it("keeps unreviewed messages actionable after forms and intake are complete", () => {
    const html = render({ hasTasks: true, unreadCount: 1 });
    expect(html).toContain("Action needed");
    expect(html).not.toContain("Up to date");
    expect(html).toContain("1 unread message");
  });

  it("shows no status tag when the intake could not be checked", () => {
    const html = render({ intakeStatus: "unavailable" });
    expect(html).not.toContain("Up to date");
    expect(html).not.toContain("Action needed");
  });

  it("keeps a known incomplete intake actionable when treatment forms could not be checked", () => {
    const html = render({ intakeStatus: "outstanding", hasTasks: true, formsDue: 1, signedFormsCount: null });
    expect(html).toContain("Action needed");
    expect(html).toContain("Complete your history before your visit.");
    expect(html).not.toContain("1 form to complete");
    expect(html).not.toContain("Up to date");
    expect(html).toContain("We couldn’t check your treatment forms.");
  });
});

describe("V6 treatment forms row counts consent forms only", () => {
  it("reports no treatment form due when the health intake is the only open task", () => {
    const html = render({ intakeStatus: "outstanding", hasTasks: true, formsDue: 0, signedFormsCount: 2 });
    expect(html).toContain("Action needed");
    expect(html).toContain("Complete your history before your visit.");
    expect(html).toMatch(/data-task="forms"[\s\S]*2 completed forms/);
    expect(html).not.toContain("form to complete");
    expect(html).not.toMatch(/<a[^>]*>Review forms/);
  });

  it("still puts the task list first when only the health intake is open", () => {
    const html = render({ intakeStatus: "outstanding", hasTasks: true, formsDue: 0 });
    expect(html).toContain("No upcoming appointments");
    expect(html.indexOf('data-task="intake"')).toBeLessThan(html.indexOf("No upcoming appointments"));
  });

  it("is passed the unsigned consent count without the intake added", () => {
    const page = readFileSync("app/portal/page.tsx", "utf8");
    expect(page).toContain("formsDue={unsignedConsentTemplates.length}");
    expect(page).not.toMatch(/formsDue=\{[^}]*hasIntakeAction/);
  });
});

describe("V6 shortcut cards", () => {
  it("sit in their own grid that keeps two columns on a phone", () => {
    expect(render()).toContain('data-testid="portal-shortcuts"');
    const css = readFileSync("app/portal/portal-home.module.css", "utf8");
    const phone = css.slice(css.indexOf("@media (max-width: 700px)"));
    expect(phone).toMatch(/\.quickGrid\s*\{[^}]*grid-template-columns:\s*repeat\(2/);
    // .resource spans 5 tracks in the page grid; inside the shortcut grid it must take one cell.
    expect(css).toMatch(/\.quickGrid > \.resource\s*\{[^}]*grid-column:\s*auto/);
  });
});
