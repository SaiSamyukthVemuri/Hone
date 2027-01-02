import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ContactLinks } from "@/app/(app)/clients/ContactLinks";

const render = (phone: string | null, email: string | null) => renderToStaticMarkup(createElement(ContactLinks, { phone, email }));
const hrefs = (html: string) => [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);

describe("call and email under the client's name", () => {
  it("calls the number and emails the address, and says which is which", () => {
    const html = render(" +1 (416) 555-0100 ", "client+test@example.test");
    expect(hrefs(html)).toEqual(["tel:+14165550100", "mailto:client%2Btest@example.test"]);
    expect(html).toContain(">Call +1 (416) 555-0100</a>");
    expect(html).toContain(">Email client+test@example.test</a>");
  });
  it("shows only what is on file, and nothing when neither is", () => {
    expect(hrefs(render("4165550100", null))).toEqual(["tel:4165550100"]);
    expect(hrefs(render("  ", "a@example.test"))).toEqual(["mailto:a@example.test"]);
    expect(render(null, " ")).toBe("");
  });
  it("offers no link that would dial or write to the wrong place", () => {
    const html = render("416-555-0100 ext 5", "a@example.test?bcc=b@example.test");
    expect(hrefs(html)).toEqual([]);
    expect(html).toContain("416-555-0100 ext 5");
  });
  it("is what the appointment page shows for its client", () => {
    const page = readFileSync("app/(app)/calendar/[id]/page.tsx", "utf8");
    expect(page).toMatch(/<\/nav>\s*<ContactLinks phone=\{client\.phone\} email=\{client\.email\} \/>/);
  });
});
