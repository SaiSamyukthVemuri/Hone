import { describe, expect, it } from "vitest";
import { httpHeadersToSpanAttributes } from "@sentry/core";
import { scrubSpan, scrubTransactionEvent } from "@/lib/observability/sentry-scrub";

// On the Node and edge runtimes, @sentry/nextjs copies every incoming request
// header that is not on its short deny list onto the request's root span as
// http.request.header.* (sendDefaultPii: false keeps referer and Next's router
// headers). Hone sends Referrer-Policy strict-origin-when-cross-origin, so a
// same-origin request carries the full previous URL, including a directory or
// waitlist search such as /clients?q=<client name>. Next's router state tree
// carries the same search params, URL-encoded.

const NAME = /Rosalind|Probe|rosalind%40example|Rosalind%20Probe|Rosalind\+Probe/i;

const ROUTER_TREE = encodeURIComponent(
  JSON.stringify(["", { children: ["(app)", { children: ["clients", { children: ['__PAGE__?{"q":"Rosalind Probe"}', {}] }] }] }, null, null, true]),
);

function sdkHeaderAttributes(): Record<string, string> {
  return httpHeadersToSpanAttributes(
    {
      referer: "https://app.example/clients?q=Rosalind+Probe&email=rosalind%40example.com",
      "next-url": "/clients?q=Rosalind%20Probe",
      "next-router-state-tree": ROUTER_TREE,
      "user-agent": "Mozilla/5.0",
      accept: "text/x-component",
    },
    false,
  );
}

describe("server and edge request headers on spans lose client search text", () => {
  it("control: the SDK really copies referer and the router state tree onto the span", () => {
    const attrs = sdkHeaderAttributes();
    expect(JSON.stringify(attrs)).toMatch(NAME);
    expect(Object.keys(attrs)).toEqual(
      expect.arrayContaining(["http.request.header.referer", "http.request.header.next_router_state_tree"]),
    );
  });

  it("the root span in a server transaction's trace context keeps no search text", () => {
    const tx = scrubTransactionEvent({
      type: "transaction",
      transaction: "GET /clients/[id]",
      contexts: { trace: { op: "http.server", data: { "sentry.op": "http.server", ...sdkHeaderAttributes() } } },
      spans: [],
    } as never) as unknown as { contexts: { trace: { data: Record<string, unknown> } } };
    const data = tx.contexts.trace.data;
    expect(JSON.stringify(data)).not.toMatch(NAME);
    expect(data["http.request.header.referer"]).toBe("https://app.example/clients");
    expect(data["http.request.header.user_agent"]).toBe("Mozilla/5.0");
  });

  it("a child span and a standalone span keep no search text", () => {
    const tx = scrubTransactionEvent({
      type: "transaction",
      spans: [{ op: "http.server", description: "GET /clients/[id]", data: { ...sdkHeaderAttributes() } }],
    } as never) as unknown as { spans: { data: Record<string, unknown> }[] };
    expect(JSON.stringify(tx.spans[0].data)).not.toMatch(NAME);
    const standalone = scrubSpan({ description: "GET /clients/[id]", data: { ...sdkHeaderAttributes() } });
    expect(JSON.stringify(standalone.data)).not.toMatch(NAME);
  });
});
