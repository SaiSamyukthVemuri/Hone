import { describe, expect, it } from "vitest";

const { createElement } = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { SaveStatus } = await import("@/components/sessions/save-status");

const html = (state: Parameters<typeof SaveStatus>[0]["state"], onRetry?: () => void) =>
  renderToStaticMarkup(createElement(SaveStatus, { state, onRetry }));

describe("SaveStatus", () => {
  it("uses no pronouns", () => {
    expect(html({ status: "failed", message: "x" }, () => undefined)).not.toMatch(/\b(she|he|her|his|they)\b/i);
  });
});
