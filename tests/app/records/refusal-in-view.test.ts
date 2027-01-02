// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AddExposureIncidentForm, EditExposureIncidentForm } from "@/app/(app)/records/record-forms";
import type { RecordActionResult } from "@/app/(app)/records/actions";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TOO_LONG = "Not saved. “How the exposure occurred” is too long.";
const scrolled: { text: string | null; role: string | null; options: unknown }[] = [];
let host: HTMLElement;
let root: ReturnType<typeof createRoot>;
let answer: (r: RecordActionResult) => void;
const action = () => new Promise<RecordActionResult>((resolve) => { answer = resolve; });

beforeEach(() => {
  scrolled.length = 0;
  Element.prototype.scrollIntoView = function (this: Element, options) {
    scrolled.push({ text: this.textContent, role: this.getAttribute("role"), options });
  };
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  Reflect.deleteProperty(Element.prototype, "scrollIntoView");
});

const record = { id: "r", incident_date: "2027-01-02", exposed_person_full_name: "Test Person", exposed_person_address: null, exposed_person_phone: null, exposure_details: "", action_taken: "", staff_involved_name: "", notes: null };
const FORMS = {
  add: () => createElement(AddExposureIncidentForm, { action, clients: [], staff: [] }),
  edit: () => createElement(EditExposureIncidentForm, { action, record } as never),
};
const details = () => host.querySelector<HTMLTextAreaElement>('[name="exposure_details"]')!;
const save = () => act(async () => void host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
const reply = (r: RecordActionResult) => act(async () => answer(r));
const REFUSED = { text: TOO_LONG, role: "alert", options: { block: "nearest" } };

describe.each(["add", "edit"] as const)("a refused incident, %s form", (kind) => {
  it("brings the announced message into view on every refusal and keeps the typed text", async () => {
    act(() => root.render(FORMS[kind]()));
    details().value = "long text";
    await save();
    expect(scrolled).toEqual([]);
    await reply({ ok: false, error: TOO_LONG });
    expect(scrolled).toEqual([REFUSED]);
    await save();
    await reply({ ok: false, error: TOO_LONG });
    expect(scrolled).toEqual([REFUSED, REFUSED]);
    expect(details().value).toBe("long text");
  });
  it("does not move the page after a good save", async () => {
    act(() => root.render(FORMS[kind]()));
    await save();
    await reply({ ok: true });
    expect(host.textContent).toContain("Record saved.");
    expect(scrolled).toEqual([]);
  });
});
