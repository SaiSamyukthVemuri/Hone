import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const studio: Record<string, unknown> = { id: "studio", name: "Example Studio", timezone: "America/Toronto" };
vi.mock("@/lib/supabase/queries", () => ({ requirePractitionerWithStudio: async () => ({ practitioner: { role: "owner" }, studio }) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/booking/new-client-admission", () => ({ getNewClientAdmissionMode: async () => ({ ok: true, mode: "open" }) }));
vi.mock("@/lib/booking/studio-wide-availability", () => ({ getStudioWideDefaultsSafe: async () => [] }));
vi.mock("@/lib/settings/nav-registry", () => ({ getSettingsNavigation: async () => ({ items: [], reachable: [] }) }));
vi.mock("@/app/(app)/settings/integrations/text-messaging/TextsToTurnOn", () => ({ TextsToTurnOn: "aside" }));
vi.mock("next/link", async () => {
  const { createElement } = await import("react");
  return { default: ({ prefetch: _prefetch, ...rest }: Record<string, unknown>) => createElement("a", rest), useLinkStatus: () => ({ pending: false }) };
});
const { default: SettingsIndexPage } = await import("@/app/(app)/settings/page");

type Summary = ReactElement<{ studio: unknown }> & { type: (props: { studio: unknown }) => Promise<ReactElement> };
async function bookingSummary(): Promise<string> {
  const page = (await SettingsIndexPage()) as ReactElement<{ children: unknown[] }>;
  const summary = page.props.children.find((child) => typeof (child as Summary | null)?.type === "function") as Summary;
  return renderToStaticMarkup(await summary.type(summary.props));
}

describe("what the settings overview says about booking", () => {
  beforeEach(() => delete studio.studio_managed_appointments);
  it("says new clients can book when they can", async () => {
    expect(await bookingSummary()).toContain("Accepting new bookings");
  });
  it("never says new bookings are open while the studio manages every appointment", async () => {
    studio.studio_managed_appointments = true;
    const html = await bookingSummary();
    expect(html).not.toContain("Accepting new bookings");
    expect(html).toContain("Online booking is off");
    expect(html).toContain('href="/settings/studio/client-self-service"');
  });
});
