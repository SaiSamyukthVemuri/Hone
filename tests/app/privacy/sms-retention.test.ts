import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import PrivacyPolicyPage from "@/app/privacy/page";
import { policyDates } from "@/lib/legal/policy-dates";

vi.mock("next/font/local", () => ({ default: () => ({ className: "", variable: "" }) }));

it("says what is kept after a STOP and with an agreement, in that order, and nothing about replies saved the old way", () => {
  const text = renderToStaticMarkup(createElement(PrivacyPolicyPage))
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ");
  const said = [
    "It stays when a studio archives or deletes a client record, when a client record is erased, and when a studio closes",
    "Section 4 says which numbers a STOP covers.",
    "We keep this record for as long as Hone sends text messages and do not set a fixed deletion date.",
    "Because this record is what keeps us from texting you again, we keep it even when you ask us to delete your information.",
    `or on a consent page the studio sent you by email, on or after ${policyDates().published}, we keep a record of your agreement for that studio`,
  ];
  const at = said.map((sentence) => text.indexOf(sentence));
  expect(at).not.toContain(-1);
  expect(at).toEqual([...at].sort((a, b) => a - b));
  expect(text).not.toMatch(/Before Hone saves|only when Hone saves|the block can be lost/);
});
