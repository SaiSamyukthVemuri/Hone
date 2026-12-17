// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { Breadcrumb } from "@sentry/nextjs";
import { htmlTreeAsString } from "@sentry/browser-utils";
import { scrubBreadcrumb } from "@/lib/observability/sentry-scrub";

// The browser SDK names a clicked or typed-in element with htmlTreeAsString,
// which appends the element's aria-label, type, name, title and alt VALUES.
// Hone labels carry client names and note text (for example "Edit pinned note
// for <client>: <note>"), so those values must not reach Sentry.

const CLIENT = "Jane Example";
const NOTE = "reacted to blend at upper lip";
const LEAK = /Jane|Example|reacted|blend|upper lip/;

function uiCrumb(message: string, category = "ui.click"): Breadcrumb {
  return { category, message } as Breadcrumb;
}

function sdkTarget(build: (doc: Document) => Element): string {
  document.body.innerHTML = "";
  return htmlTreeAsString(build(document), { maxStringLength: 80 });
}

function pinButton(doc: Document): Element {
  const card = doc.createElement("div");
  card.className = "card";
  const button = doc.createElement("button");
  button.className = "pin-edit";
  button.setAttribute("aria-label", `Edit pinned note for ${CLIENT}: ${NOTE}`);
  button.setAttribute("title", `Pinned for ${CLIENT}`);
  card.appendChild(button);
  doc.body.appendChild(card);
  return button;
}

describe("ui breadcrumbs lose attribute values", () => {
  it("control: the SDK really writes the aria-label value into the breadcrumb target", () => {
    expect(sdkTarget(pinButton)).toMatch(LEAK);
  });

  it("a click on a name- and note-bearing control keeps the element shape, not the text", () => {
    const out = scrubBreadcrumb(uiCrumb(sdkTarget(pinButton)));
    expect(out?.message).not.toMatch(LEAK);
    expect(out?.message).toContain("button.pin-edit");
    expect(out?.message).toContain("[aria-label]");
    expect(out?.message).toContain("[title]");
  });

  it("an input's name and title values are dropped on ui.input too", () => {
    const target = sdkTarget((doc) => {
      const input = doc.createElement("input");
      input.id = "client-search";
      input.setAttribute("type", "text");
      input.setAttribute("name", `notes-${CLIENT}`);
      input.setAttribute("title", NOTE);
      doc.body.appendChild(input);
      return input;
    });
    const out = scrubBreadcrumb(uiCrumb(target, "ui.input"));
    expect(out?.message).not.toMatch(LEAK);
    expect(out?.message).toContain("input#client-search");
  });

  it("fails closed when a value contains the closing quote-bracket", () => {
    const out = scrubBreadcrumb(uiCrumb(`button[aria-label="${CLIENT}"] > x"][title="${NOTE}"]`));
    expect(out?.message).not.toMatch(LEAK);
  });

  it("fails closed to [element] when a value contains a quote-bracket followed by a child separator", () => {
    const out = scrubBreadcrumb(uiCrumb(`button[aria-label="Jane"] > Example"]`));
    expect(out?.message).toBe("[element]");
  });

  it("leaves a ui breadcrumb with no attributes unchanged", () => {
    expect(scrubBreadcrumb(uiCrumb("div.card > button#save.btn"))?.message).toBe("div.card > button#save.btn");
    expect(scrubBreadcrumb(uiCrumb("clicked Save"))?.message).toBe("clicked Save");
  });

  it("does not touch non-ui breadcrumbs", () => {
    const crumb = { category: "navigation", message: 'x[title="kept"]' } as Breadcrumb;
    expect(scrubBreadcrumb(crumb)?.message).toBe('x[title="kept"]');
  });
});
