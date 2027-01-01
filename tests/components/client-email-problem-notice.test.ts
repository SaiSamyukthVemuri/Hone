import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ClientEmailProblemNotice } from "@/components/appointment/client-email-problem-notice";

const html = (value: string | string[] | undefined) => renderToStaticMarkup(createElement(ClientEmailProblemNotice, { value }));

describe("the visit page says when a client was not emailed", () => {
  it.each([["not_sent", "The client was not emailed."], ["unconfirmed", "couldn’t confirm"], ["closed", "may already have been sent"], ["no_address", "There is no confirmed email address for this client"]])("explains %s", (value, text) => {
    expect(html(value)).toContain(text);
    expect(html(value)).toContain('role="status"');
  });
  it.each([undefined, "", "other", ["not_sent"]])("shows nothing for %s", (value) => expect(html(value)).toBe(""));
});
