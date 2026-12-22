import { createElement, type ReactElement } from "react";
import { renderToReadableStream } from "react-dom/server.browser";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ require: vi.fn(), services: vi.fn(), admission: vi.fn(), invited: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({ requirePractitionerWithStudio: m.require }));
vi.mock("@/lib/booking/queries", () => ({ getActiveServices: m.services }));
vi.mock("@/lib/booking/new-client-admission", () => ({ getNewClientAdmissionMode: m.admission, invitedBookingRefusalKind: m.invited }));
vi.mock("next/navigation", async (orig) => ({ ...(await orig<Record<string, unknown>>()), useRouter: () => ({ replace: () => undefined, push: () => undefined, prefetch: () => undefined }), usePathname: () => "/message-preview", useSearchParams: () => new URLSearchParams() }));

import MessagePreviewPage from "@/app/(app)/message-preview/page";
import { localDateString } from "@/lib/booking/tz";
import { BASE_STUDIO } from "../../lib/message-preview/harness";

const service = { id: "svc", name: "Consultation", modality: "consultation", pre_care_instructions: "Synthetic", price_cents: 12345 };
async function render(search: Record<string, string> = {}, role = "owner", studio: Record<string, unknown> = {}) {
  m.require.mockResolvedValue({ practitioner: { id: "p", role }, studio: { ...BASE_STUDIO, ...studio } });
  const element = (await MessagePreviewPage({ searchParams: Promise.resolve(search) })) as ReactElement;
  const stream = await renderToReadableStream(createElement("main", null, element));
  await stream.allReady;
  return new Response(stream).text();
}

beforeEach(() => {
  vi.clearAllMocks();
  m.services.mockResolvedValue([service]);
  m.admission.mockResolvedValue({ ok: true, mode: "open" });
  m.invited.mockResolvedValue(null);
});

describe("the message preview page", () => {
  it.each(["practitioner", "receptionist"])("refuses a %s before it reads anything else", async (role) => {
    const html = await render({}, role);
    expect(html).toContain("Only studio owners can see the message preview.");
    expect(m.services).not.toHaveBeenCalled();
    expect(m.admission).not.toHaveBeenCalled();
  });

  it("reads services for the signed-in studio only, without prices, and says nothing is sent", async () => {
    const html = await render({ service: "someone-elses" });
    expect(m.services).toHaveBeenCalledWith(BASE_STUDIO.id, { includePrices: false });
    expect(html).toContain("Nothing is sent.");
    for (const id of ["confirmation", "reminder_24h", "reminder_2h", "aftercare"]) expect(html).toContain(`message-step-${id}`);
    expect(html).not.toMatch(/12345|123\.45|\$\d/);
  });

  it("shows no messages for a time that has passed today", async () => {
    const html = await render({ date: localDateString(new Date(), BASE_STUDIO.timezone), time: "00:00" });
    expect(html).toContain("Choose a time that has not passed.");
    expect(html).not.toContain("message-step-");
  });

  it("asks for a service when there is none", async () => {
    m.services.mockResolvedValue([]);
    expect(await render()).toContain("Add a service first.");
  });

  it("shows an error, not an empty list, when services cannot be read", async () => {
    m.services.mockRejectedValue(new Error("private detail"));
    const html = await render();
    expect(html).toContain("Your services could not be loaded.");
    expect(html).not.toMatch(/private detail|Add a service first/);
  });

  it("shows an error when the studio's time zone cannot be read", async () => {
    expect(await render({}, "owner", { timezone: "Not/AZone" })).toContain("time zone could not be read.");
  });

  it("says so when the admission setting cannot be read, instead of guessing", async () => {
    m.admission.mockResolvedValue({ ok: false });
    expect(await render({ how: "online_new" })).toContain("This could not be checked.");
  });
});
