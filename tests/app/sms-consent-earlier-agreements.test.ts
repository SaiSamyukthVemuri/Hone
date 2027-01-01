// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import Page from "@/app/sms-consent/page";

vi.mock("next/font/local", () => ({ default: () => ({ className: "", variable: "", style: { fontFamily: "x" } }) }));

describe("/sms-consent is truthful about earlier agreements", () => {
  it("says they are kept as given and when a client must agree again", async () => {
    const page = new DOMParser().parseFromString(renderToStaticMarkup(await Page()), "text/html");
    const text = page.body.textContent!.replace(/\s+/g, " ");
    const section = text.slice(text.indexOf("Earlier consent was given under"), text.indexOf("Where and how a person opts in: waitlist texts"));
    expect(section).not.toMatch(/valid/i);
    expect(section).toContain("kept exactly as given");
    expect(section).toContain("If Hone did not record both the mobile number and the wording, the client must agree again before Hone sends them appointment texts.");
  });
});
