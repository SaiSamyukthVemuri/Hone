import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import PrivacyPolicyPage from "@/app/privacy/page";

vi.mock("next/font/local", () => ({ default: () => ({ className: "", variable: "" }) }));

it("qualifies opt-out retention and booking consent separately before describing the new records", () => {
  const text = renderToStaticMarkup(createElement(PrivacyPolicyPage))
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ");
  expect(text).toContain("If all matching records are permanently deleted, the block can be lost.");
  expect(text).toContain("Before Hone saves replies separately, replying START does not restore texts in Hone.");
  expect(text).toContain("The following opt-out rules apply only to replies saved in a separate record. Text-message opt-outs.");
  expect(text).toContain("Your client record shows when you agreed to texts. It does not include the exact wording or version of the question.");
  expect(text).toContain("The following description applies only when Hone saves the wording with your agreement. Text-message consent.");
});
