// @vitest-environment jsdom
import { createElement as h, type FormHTMLAttributes, type ReactElement, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import RootLayout from "@/app/layout";

vi.mock("@/app/_fonts/app-fonts", () => ({ fraunces: { variable: "" }, inter: { variable: "" } }));

afterEach(() => document.body.replaceChildren());

// The page as a browser gets it, before any of the page's own code has arrived.
function drawnPage(content: ReactNode) {
  const window = document.body.appendChild(document.createElement("iframe")).contentWindow!;
  window.document.open();
  window.document.write(renderToString(h(RootLayout, null, content)));
  window.document.close();
  const seen: { sentByTheBrowser: boolean }[] = [];
  window.addEventListener("submit", (event) => {
    seen.push({ sentByTheBrowser: !event.defaultPrevented });
    event.preventDefault();
  });
  return { window, seen, form: window.document.querySelector("form")! };
}

const answer = h("input", { name: "address", defaultValue: "1 Test Street" });
const save = h("button", { type: "submit" }, "Save");

it("a form that needs the page's code sends nothing before that code has arrived", () => {
  const { form, seen } = drawnPage(h("form", { onSubmit: () => {} }, answer, save));
  form.querySelector("button")!.click();
  form.requestSubmit();
  expect(seen).toEqual([{ sentByTheBrowser: false }, { sentByTheBrowser: false }]);
  expect(form.querySelector("input")!.value).toBe("1 Test Street");
});

it.each<[string, FormHTMLAttributes<HTMLFormElement>, ReactElement]>([
  ["a search", { method: "get" }, save],
  ["a search with its own page", { action: "/clients", method: "get" }, save],
  ["a server action", { action: "", method: "POST" }, save],
  ["a button with its own action", {}, h("button", { type: "submit", formAction: "/other" }, "Save")],
])("%s still works without the page's code", (_, props, button) => {
  const { form, seen } = drawnPage(h("form", props, answer, button));
  form.querySelector("button")!.click();
  expect(seen).toEqual([{ sentByTheBrowser: true }]);
});

it("React still keeps an early press on a form with a client action", () => {
  const { form, window } = drawnPage(h("form", { action: () => {} }, answer, save));
  form.querySelector("button")!.click();
  expect((window.document as unknown as { $$reactFormReplay?: unknown[] }).$$reactFormReplay?.[0]).toBe(form);
});
