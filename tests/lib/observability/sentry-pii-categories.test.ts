import { describe, expect, it } from "vitest";
import type { Breadcrumb, ErrorEvent, Event } from "@sentry/nextjs";
import { scrubBreadcrumb, scrubErrorEvent, scrubTransactionEvent } from "@/lib/observability/sentry-scrub";

const NAME = "Avery Quintessa";
const EMAIL = "avery.quintessa@example.invalid";
const PHONE = "+1 604 555 0199";
const CLINICAL = "blend at intensity 4, mild erythema on the upper lip";
const QUERY_SECRET = "quintessa-search-term";
const ALL = [NAME, EMAIL, PHONE, CLINICAL, QUERY_SECRET, "Avery", "Quintessa", "erythema"];

function leaks(payload: unknown): string[] {
  const text = JSON.stringify(payload);
  return ALL.filter((s) => text.includes(s));
}

function errorEvent(over: Partial<ErrorEvent>): ErrorEvent {
  return { type: undefined, event_id: "e", ...over } as ErrorEvent;
}

describe("client names", () => {
  it("are removed from named fields in extra, contexts, tags, user and request data", () => {
    const out = scrubErrorEvent(errorEvent({
      extra: { client_name: NAME, first_name: "Avery", last_name: "Quintessa", name: NAME },
      contexts: { booking: { clientName: NAME, display_name: NAME } },
      tags: { client_name: NAME },
      user: { username: NAME, name: NAME },
      request: { url: "https://app.example.invalid/clients", data: { full_name: NAME, preferred_name: "Avery" } },
    }));
    expect(leaks(out)).toEqual([]);
  });
  it("are removed from a database duplicate-key detail in an exception message", () => {
    const out = scrubErrorEvent(errorEvent({
      exception: { values: [{ type: "Error", value: `duplicate key value violates unique constraint "clients_studio_name_key" Key (studio_id, name)=(7, ${NAME}) already exists.` }] },
      message: `Key (name)=(${NAME}) is not present in table "clients".`,
    }));
    expect(leaks(out)).toEqual([]);
    expect(JSON.stringify(out)).toContain("clients_studio_name_key");
  });
  it("are removed from browser click breadcrumbs that carry an element label", () => {
    const out = scrubBreadcrumb({ category: "ui.click", message: `button.client-row[aria-label="Open ${NAME}"]` });
    expect(leaks(out)).toEqual([]);
  });
});

describe("emails", () => {
  it("are removed everywhere, by key and by value", () => {
    const out = scrubErrorEvent(errorEvent({
      message: `could not deliver to ${EMAIL}`,
      exception: { values: [{ type: "Error", value: `Resend rejected ${EMAIL}` }] },
      extra: { email: EMAIL, recipient: EMAIL },
      user: { email: EMAIL },
      request: { url: `https://app.example.invalid/invite/${EMAIL}`, data: { to: EMAIL } },
      breadcrumbs: [{ category: "custom", message: `sent to ${EMAIL}`, data: { contact: EMAIL } }],
    }));
    expect(leaks(out)).toEqual([]);
  });
});

describe("phone numbers", () => {
  it("are removed everywhere, by key and by value", () => {
    const out = scrubErrorEvent(errorEvent({
      message: `Twilio 21211 for ${PHONE}`,
      exception: { values: [{ type: "Error", value: `invalid To number ${PHONE}` }] },
      extra: { phone: PHONE, to: PHONE },
      request: { url: "https://app.example.invalid/sms", data: { mobile: PHONE, body: `reply to ${PHONE}` } },
      breadcrumbs: [{ category: "custom", message: `texting ${PHONE}` }],
    }));
    expect(leaks(out)).toEqual([]);
  });
});

describe("clinical text", () => {
  it("is removed from clinical fields in extra, contexts, request data and breadcrumbs", () => {
    const out = scrubErrorEvent(errorEvent({
      extra: { notes: CLINICAL, treatment: { modality: "blend", observations: CLINICAL } },
      contexts: { session: { skin_reaction: CLINICAL, clinical_notes: CLINICAL } },
      request: { url: "https://app.example.invalid/sessions", data: { assessment: CLINICAL, block: { observation: CLINICAL } } },
      breadcrumbs: [{ category: "custom", data: { treatment_notes: CLINICAL } }],
    }));
    expect(leaks(out)).toEqual([]);
  });
});

describe("query strings", () => {
  it("are removed from the request url and query string", () => {
    const out = scrubErrorEvent(errorEvent({
      request: { url: `https://app.example.invalid/clients?q=${QUERY_SECRET}#${QUERY_SECRET}`, query_string: `q=${QUERY_SECRET}` },
    }));
    expect(leaks(out)).toEqual([]);
    expect(out.request?.url).toBe("https://app.example.invalid/clients");
  });
  it("are removed from browser fetch, xhr and navigation breadcrumbs", () => {
    const crumbs: Breadcrumb[] = [
      { category: "fetch", data: { url: `/api/clients?search=${QUERY_SECRET}`, method: "GET" } },
      { category: "xhr", data: { url: `/api/clients?search=${QUERY_SECRET}` } },
      { category: "navigation", data: { from: `/clients?q=${QUERY_SECRET}`, to: "/clients" } },
    ];
    for (const b of crumbs) expect(leaks(scrubBreadcrumb(b))).toEqual([]);
  });
  it("are removed from server outbound http breadcrumbs, where database filters carry search terms", () => {
    const out = scrubBreadcrumb({
      category: "http",
      type: "http",
      data: { url: `https://db.example.invalid/rest/v1/clients?name=ilike.*${QUERY_SECRET}*&select=id`, "http.method": "GET", status_code: 200 },
    });
    expect(leaks(out)).toEqual([]);
    expect((out?.data as Record<string, unknown>).url).toBe("https://db.example.invalid/rest/v1/clients");
  });
  it("are removed from urls inside free text: messages, exception values and breadcrumb messages", () => {
    const out = scrubErrorEvent(errorEvent({
      message: `fetch failed: GET https://db.example.invalid/rest/v1/clients?name=ilike.${QUERY_SECRET} 500`,
      exception: { values: [{ type: "TypeError", value: `Failed to fetch /api/clients?q=${QUERY_SECRET}` }] },
      breadcrumbs: [{ category: "custom", message: `retrying /api/clients?q=${QUERY_SECRET}&page=2` }],
    }));
    expect(leaks(out)).toEqual([]);
    expect(out.message).toContain("https://db.example.invalid/rest/v1/clients");
  });
  it("are removed from span urls in transactions", () => {
    const out = scrubTransactionEvent({
      type: "transaction",
      transaction: `GET /clients?q=${QUERY_SECRET}`,
      spans: [{ description: `GET https://db.example.invalid/rest/v1/clients?name=eq.${QUERY_SECRET}`, data: { "http.url": `https://db.example.invalid/rest/v1/clients?name=eq.${QUERY_SECRET}`, "http.query": `name=eq.${QUERY_SECRET}` } }],
    } as unknown as Event);
    expect(leaks(out)).toEqual([]);
  });
});
