// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import type { ErrorEvent, Event } from "@sentry/nextjs";
import * as Browser from "@sentry/browser";
import { htmlTreeAsString } from "@sentry/browser-utils";
import { scrubBreadcrumb, scrubErrorEvent, scrubSpan, scrubTransactionEvent } from "@/lib/observability/sentry-scrub";

const CLIENT = "Avery Quintessa";
const NOTE = "blend at intensity 4 on the upper lip";
const LEAK = /Avery|Quintessa|blend|upper lip/;

function labelled(tag: string, attributes: Record<string, string>): HTMLElement {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  document.body.appendChild(node);
  return node;
}

const SURFACES: [string, () => HTMLElement][] = [
  ["Charting V11: a treated-area remove button", () => labelled("button", { class: "min-h-11", "aria-label": `Remove treatment area ${NOTE}` })],
  ["Charting V11: a reopen field with typed text", () => labelled("textarea", { id: "reopen-reason-1", title: NOTE })],
  ["Portal V6: a document link and a photo", () => labelled("img", { alt: `Photo of ${CLIENT}`, class: "h-full" })],
  ["Books: an expense checkbox and its vendor", () => labelled("input", { type: "checkbox", name: CLIENT, "aria-label": `Select ${CLIENT} on Dec 3` })],
  ["Statements: the client's statement link", () => labelled("a", { class: "inline-flex", "aria-label": `Statement for ${CLIENT}` })],
];

async function beforeSendInput(capture: () => void): Promise<ErrorEvent> {
  let seen: ErrorEvent | undefined;
  Browser.init({
    dsn: "https://public@o0.ingest.example.invalid/1",
    defaultIntegrations: false,
    transport: () => ({ send: async () => ({}), flush: async () => true }),
    beforeSend: (event) => {
      seen = structuredClone(event) as ErrorEvent;
      return null;
    },
  });
  capture();
  await Browser.flush(1000);
  if (!seen) throw new Error("the SDK sent no event");
  return seen;
}

afterEach(async () => {
  document.body.innerHTML = "";
  await Browser.close(0);
});

describe.each(SURFACES)("%s", (_name, build) => {
  it("control: the SDK writes the label into the element name", () => {
    expect(htmlTreeAsString(build())).toMatch(LEAK);
  });
  it("loses its text in click breadcrumbs and interaction spans", () => {
    const target = htmlTreeAsString(build());
    const crumb = scrubBreadcrumb({ category: "ui.click", message: target });
    const standalone = scrubSpan({ op: "ui.interaction.click", description: target, data: { "sentry.op": "ui.interaction.click" } });
    const transaction = scrubTransactionEvent({
      type: "transaction",
      contexts: { trace: { op: "pageload", data: { "lcp.element": target } } },
      spans: [{ op: "ui.interaction.click", description: target, data: { "cls.source.1": target } }],
    } as unknown as Event);
    for (const payload of [crumb, standalone, transaction]) expect(JSON.stringify(payload)).not.toMatch(LEAK);
  });
});

describe("the element name the SDK builds", () => {
  it("holds nothing but the tag, id, classes and the five attributes the scrubber strips", () => {
    const node = labelled("button", {
      placeholder: NOTE,
      value: NOTE,
      "data-client": CLIENT,
      "data-testid": CLIENT,
      "aria-description": NOTE,
      "aria-valuetext": NOTE,
    });
    node.textContent = `${CLIENT} ${NOTE}`;
    expect(htmlTreeAsString(node)).not.toMatch(LEAK);
  });
});

describe("elements inside a captured non-Error value", () => {
  const button = () => labelled("button", { class: "pin-edit", "aria-label": `Edit pinned note for ${CLIENT}: ${NOTE}` });

  it("control: the SDK serialises the element, label included, into extra", async () => {
    const event = await beforeSendInput(() => Browser.captureException({ reason: "x", node: button() }));
    expect(JSON.stringify(event.extra)).toMatch(LEAK);
  });
  it("lose their label text but keep the element shape", async () => {
    const event = await beforeSendInput(() => Browser.captureException({ reason: "x", node: button() }));
    const out = JSON.stringify(scrubErrorEvent(event));
    expect(out).not.toMatch(LEAK);
    expect(out).toContain("button.pin-edit[aria-label]");
  });
  it("lose the target of a rejected DOM event", async () => {
    const node = labelled("img", { alt: `Photo of ${CLIENT}` });
    let rejected: unknown;
    node.addEventListener("error", (event) => {
      rejected = event;
    });
    node.dispatchEvent(new window.Event("error"));
    const event = await beforeSendInput(() => Browser.captureException(rejected));
    expect(JSON.stringify(scrubErrorEvent(event))).not.toMatch(LEAK);
  });
  it("become [element] when a label cannot be bounded", () => {
    const out = scrubErrorEvent({
      extra: { node: `[HTMLElement: button[aria-label="Avery"] > Quintessa"]]` },
    } as unknown as ErrorEvent);
    expect(out.extra).toEqual({ node: "[HTMLElement: [element]]" });
  });
});

describe("streamed web-vital attributes", () => {
  it("lose the label text under the SDK's prefixed names too", () => {
    const target = htmlTreeAsString(labelled("a", { "aria-label": `Statement for ${CLIENT}` }));
    const span = scrubSpan({
      op: "ui.webvital.lcp",
      description: target,
      data: { "browser.web_vital.lcp.element": target, "browser.web_vital.cls.source.2": target },
    });
    expect(JSON.stringify(span)).not.toMatch(LEAK);
  });
});
