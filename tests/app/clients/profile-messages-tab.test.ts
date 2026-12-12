import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));
vi.mock("@/components/pending-link", () => ({
  PendingLink: ({ children, ...rest }: Record<string, unknown> & { children: unknown }) =>
    createElement("a", { href: rest.href, className: rest.className }, children as never),
}));
vi.mock("@/app/(app)/clients/[id]/portal-link-actions", () => ({ sendPortalLinkAction: async () => ({ ok: false, error: "x" }) }));

const { MessagesTab } = await import("@/app/(app)/clients/[id]/_profile/tabs/MessagesTab");
type Props = Parameters<typeof MessagesTab>[0];

const base: Props = {
  clientId: "c1",
  email: null,
  phone: null,
  intakeStatus: "none",
  portalAccess: {
    clientId: "c1",
    portalLoginUrl: "https://example.test/portal/login?studio=s",
    clientHasEmail: false,
    lastLinkSentAt: null,
    lastSeenAt: null,
    portalEnabled: true,
  },
  portalMessages: {
    clientId: "c1",
    clientName: "Alma",
    clientHasEmail: false,
    clientIsArchived: false,
    messages: [],
    replies: [],
    createAction: async () => ({ ok: false as const, error: "x" }),
    archiveAction: async () => ({ ok: true as const }),
    markReplySeenAction: async () => undefined,
    practitionerNames: {},
    portalEnabled: true,
  },
};
const html = (over: Partial<Props> = {}) => renderToStaticMarkup(createElement(MessagesTab, { ...base, ...over }));
const section = (out: string, id: string) => out.split(`data-testid="${id}"`)[1]!.split("</section>")[0]!;

describe("the Messages tab matches the reference layout", () => {
  it("has the tab heading", () => {
    const top = html().split('data-testid="profile-tab-top"')[1]!;
    expect(top).toContain(">Messages</h2>");
    expect(top).toContain("Client portal access and conversation history.");
  });

  it("puts portal messages then intake communication in the main column; client portal then contact details in the aside", () => {
    const [main, aside] = html().split('data-testid="profile-tab-split"')[1]!.split("<aside");
    expect(main!.indexOf('data-testid="portal-messages-card"')).toBeGreaterThan(-1);
    expect(main!.indexOf('data-testid="portal-messages-card"')).toBeLessThan(main!.indexOf('data-testid="messages-intake-communication"'));
    expect(aside!.indexOf('data-testid="portal-access-card"')).toBeGreaterThan(-1);
    expect(aside!.indexOf('data-testid="portal-access-card"')).toBeLessThan(aside!.indexOf('data-testid="messages-contact-details"'));
  });

  it("shows the empty conversation state and keeps the composer action", () => {
    const card = section(html(), "portal-messages-card");
    expect(card).toContain(">Portal messages");
    expect(card).toContain("Private client conversation");
    expect(card).toContain("No messages yet");
    expect(card).toContain("+ New message");
  });

  it("shows portal access as Enabled with Send and Copy, and the no-email hint", () => {
    const card = section(html(), "portal-access-card");
    expect(card).toContain(">Client portal</h2>");
    expect(card).toContain(">Enabled</span>");
    expect(card).toContain("Send portal link");
    expect(card).toContain("Copy login URL");
    expect(card).toContain("Add an email to this client to send a portal link.");
  });

  it("contact details say Not recorded, and Edit contact goes to the editor", () => {
    const card = section(html(), "messages-contact-details");
    expect(card.match(/Not recorded/g)).toHaveLength(2);
    expect(card).toMatch(/href="\/clients\/c1\/edit"[^>]*>Edit contact</);
    const filled = section(html({ email: "a@example.test", phone: "555-0100" }), "messages-contact-details");
    expect(filled).toContain("a@example.test");
    expect(filled).toContain("555-0100");
  });

  it("intake communication shows the email or its absence and links to Health & Forms", () => {
    const card = section(html(), "messages-intake-communication");
    expect(card).toContain("No email on file");
    expect(card).toMatch(/href="\/clients\/c1\?tab=health"[^>]*>Intake options</);
    expect(section(html({ email: "a@example.test" }), "messages-intake-communication")).toContain("a@example.test");
  });
});

describe("page.tsx wires Messages exactly as before", () => {
  const page = readFileSync("app/(app)/clients/[id]/page.tsx", "utf8");
  it("passes the same actions and portal policy", () => {
    const block = page.slice(page.indexOf("<MessagesTab"), page.indexOf("/>", page.indexOf("markReplySeenAction: markPortalReplySeenAction")));
    for (const needle of [
      "createAction: createPortalMessageAction",
      "archiveAction: archivePortalMessageAction",
      "markReplySeenAction: markPortalReplySeenAction",
      "portalEnabled: clientSelfServicePolicyFromStudio(studio).portal",
      "recentEvents: portalAccessEvents",
      "pendingTasks: portalPendingTasks",
    ]) {
      expect(block, needle).toContain(needle);
    }
  });
});
