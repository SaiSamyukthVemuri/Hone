// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { firstInvalid, revealField, revealFirstInvalid } from "@/lib/forms/reveal-first-invalid";

afterEach(() => {
  document.body.innerHTML = "";
});

it("picks the first incomplete field in the form's own order, not the error map's", () => {
  expect(firstInvalid(["name", "email", "phone"], { phone: "x", email: "y" })).toBe("email");
  expect(firstInvalid(["name", "email"], {})).toBeNull();
});

it("opens every closed section around the field, scrolls it into view and focuses it", () => {
  document.body.innerHTML = `
    <details id="outer"><summary>Outer</summary>
      <details id="inner"><summary>Inner</summary><input id="target" /></details>
    </details>`;
  const target = document.getElementById("target") as HTMLInputElement;
  const scroll = vi.fn();
  target.scrollIntoView = scroll;
  expect(revealField("target")).toBe(true);
  expect((document.getElementById("outer") as HTMLDetailsElement).open).toBe(true);
  expect((document.getElementById("inner") as HTMLDetailsElement).open).toBe(true);
  expect(scroll).toHaveBeenCalledWith(expect.objectContaining({ block: "center" }));
  expect(document.activeElement).toBe(target);
});

it("focuses the first control inside a group that is not focusable itself", () => {
  document.body.innerHTML = `<fieldset id="group"><legend>Pick</legend><input type="radio" id="a" /><input type="radio" id="b" /></fieldset>`;
  expect(revealField("group")).toBe(true);
  expect(document.activeElement?.id).toBe("a");
});

it("reports a missing field instead of failing silently", () => {
  expect(revealField("nowhere")).toBe(false);
});

it("waits for the error to render before revealing the first incomplete field", async () => {
  document.body.innerHTML = `<input id="field-email" />`;
  const key = revealFirstInvalid(["name", "email"], { email: "Enter your email address." }, (k) => `field-${k}`);
  expect(key).toBe("email");
  expect(document.activeElement).not.toBe(document.getElementById("field-email"));
  await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
  expect(document.activeElement).toBe(document.getElementById("field-email"));
});
