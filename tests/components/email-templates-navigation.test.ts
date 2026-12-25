// @vitest-environment jsdom
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => ({ pathname: "/settings/messages/email-templates" }));
const queries = vi.hoisted(() => ({ requirePractitionerWithStudio: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  usePathname: () => nav.pathname,
  useSearchParams: () => new URLSearchParams("template=waitlist_invitation"),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/components/pending-link", () => ({
  PendingLink: ({ children, pendingLabel: _pending, prefetch: _prefetch, ...rest }: { children: ReactNode; href: string; pendingLabel?: string; prefetch?: boolean }) => createElement("a", rest, children),
}));
vi.mock("@/lib/booking/new-client-admission", () => ({
  getNewClientAdmissionMode: async () => ({ ok: true, mode: "closed", source: "persisted" }),
}));
vi.mock("@/lib/booking/new-client-waitlist-durability-bridge", () => ({ newClientWaitlistCommitIsDurable: () => false }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/waitlist/operator-queue-presence", () => ({ hasActiveWaitlistEntries: async () => false }));
vi.mock("@/lib/supabase/queries", () => ({
  requirePractitionerWithStudio: queries.requirePractitionerWithStudio,
  getCurrentPractitionerWithStudio: queries.requirePractitionerWithStudio,
}));

const { resolveSettingsNav } = await import("@/lib/settings/nav");
const { SETTINGS_NAV } = await import("@/lib/settings/nav-registry");
const { buildSettingsOverview } = await import("@/lib/settings/overview");
const { SettingsShell } = await import("@/components/settings/settings-shell");
const { SettingsDirectory } = await import("@/components/settings/settings-directory");
const { NAV_ENTRIES } = await import("@/lib/search/navigation-registry");
const { default: MessagesPage } = await import("@/app/(app)/settings/messages/page");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const EDITOR = "/settings/messages/email-templates";
const studio = { id: "studio-1", slug: "synthetic", name: "Sample Studio" } as never;
const sectionsFor = async (role: "owner" | "practitioner") =>
  buildSettingsOverview(await resolveSettingsNav(SETTINGS_NAV, { role, studio }), { isOwner: role === "owner", googleCalendarEnabled: false });

let root: Root | null = null;
let host: HTMLDivElement | null = null;
afterEach(() => {
  if (root) act(() => root!.unmount());
  host?.remove();
  root = null;
  host = null;
});
async function mount(node: ReturnType<typeof createElement>) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(node));
  return host;
}

describe("Email templates navigation", () => {
  it("is a Messages destination for owners and absent for practitioners", async () => {
    const messages = (await sectionsFor("owner")).find((s) => s.name === "Messages");
    expect(messages?.links.map((l) => l.label)).toContain("Email templates");
    expect(messages?.links.find((l) => l.label === "Email templates")?.href).toBe(EDITOR);
    expect(JSON.stringify(await sectionsFor("practitioner"))).not.toContain(EDITOR);
  });

  it("is found by Find a setting, including by the emails it designs", async () => {
    const view = await mount(createElement(SettingsDirectory, { sections: await sectionsFor("owner") }));
    const input = view.querySelector("input[type=search]") as HTMLInputElement;
    for (const query of ["email templates", "waitlist email", "invitation email", "email wording"]) {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, query);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      const hrefs = [...view.querySelectorAll("a")].map((a) => a.getAttribute("href"));
      expect(hrefs, query).toContain(EDITOR);
    }
    expect(NAV_ENTRIES.find((e) => e.href === EDITOR)?.visibility).toBe("owner");
  });

  it("reads Settings / Messages / Email templates with Messages highlighted while a template is open", async () => {
    nav.pathname = EDITOR;
    const props = { sections: await sectionsFor("owner"), studioName: "Sample Studio", roleLabel: "Owner" } as Parameters<typeof SettingsShell>[0];
    const view = await mount(createElement(SettingsShell, props, createElement("p", null, "editor")));
    const crumb = [...view.querySelector('nav[aria-label="Breadcrumb"]')!.children].map((c) => c.textContent).join(" ");
    expect(crumb).toBe("Settings / Messages / Email templates");
    const sidebar = [...view.querySelectorAll('nav[aria-label="Settings categories"] a')];
    expect(sidebar.filter((a) => a.getAttribute("aria-current") === "location").map((a) => a.textContent)).toEqual(["Messages"]);
    const tab = [...view.querySelectorAll('nav[aria-label="Settings sections"] a')].find((a) => a.getAttribute("aria-current") === "page");
    expect(tab?.textContent).toBe("Email templates");
  });

  it("the texting page keeps the one Text messages tab selected", async () => {
    nav.pathname = "/settings/integrations/text-messaging";
    const props = { sections: await sectionsFor("owner"), studioName: "Sample Studio", roleLabel: "Owner" } as Parameters<typeof SettingsShell>[0];
    const view = await mount(createElement(SettingsShell, props, createElement("p", null, "texts")));
    const tabs = [...view.querySelectorAll('nav[aria-label="Settings sections"] a')];
    expect(tabs.filter((a) => a.getAttribute("aria-current") === "page").map((a) => a.textContent)).toEqual(["Text messages"]);
    expect(tabs.filter((a) => a.textContent === "Text messages")).toHaveLength(1);
    const crumb = [...view.querySelector('nav[aria-label="Breadcrumb"]')!.children].map((c) => c.textContent).join(" ");
    expect(crumb).toBe("Settings / Messages / Text messages");
  });

  it("offers an Email templates button on the Client messages page for owners only", async () => {
    const base = { id: "s-1", created_at: "2026-05-01T00:00:00Z", name: "Sample Studio", send_confirmation_emails: true, send_24h_reminders: true, send_2h_reminders: false, send_intake_reminders: true, send_confirmation_sms: false, send_24h_sms_reminders: false, send_2h_sms_reminders: false, send_waitlist_invitation_sms: false, postcare_delivery_mode: "manual" };
    vi.stubEnv("NEXT_PUBLIC_APP_ORIGIN", "https://preview.example");
    queries.requirePractitionerWithStudio.mockResolvedValue({ practitioner: { id: "p-1", role: "owner" }, studio: base, user: { id: "u-1" } });
    const owner = renderToStaticMarkup(await MessagesPage());
    const button = owner.search(new RegExp(`<a href="${EDITOR}"[^>]*>Email templates</a>`));
    expect(button).toBeGreaterThan(owner.indexOf("</header>"));
    expect(button).toBeLessThan(owner.indexOf(">Reminders</h3>"));
    const { buildMessagesOverview } = await import("@/lib/messages/overview");
    const overview = buildMessagesOverview(base as never);
    const keys = [...overview.required, ...overview.optional, overview.intakeReminder].map((r) => r.templateKey).filter(Boolean);
    expect(keys.length).toBeGreaterThan(5);
    for (const key of keys) expect(owner, String(key)).toContain(`href="${EDITOR}?template=${key}"`);
    expect(owner).toContain("Text only");
    expect(owner).not.toContain("being prepared");
    queries.requirePractitionerWithStudio.mockResolvedValue({ practitioner: { id: "p-2", role: "practitioner" }, studio: base, user: { id: "u-2" } });
    expect(renderToStaticMarkup(await MessagesPage())).not.toContain(EDITOR);
    vi.unstubAllEnvs();
  });
});
