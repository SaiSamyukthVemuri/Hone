import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
const session = vi.fn();
const createClient = vi.fn();
const readFreedTime = vi.fn();
const loadCancellationOpening = vi.fn();
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/queries", async (orig) => ({ ...(await orig<Record<string, unknown>>()), requirePractitionerWithStudio: () => session() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: () => createClient() }));
vi.mock("@/lib/waitlist/cancellation-opening-read", () => ({
  readFreedTime: (...a: unknown[]) => readFreedTime(...a),
  loadCancellationOpening: (...a: unknown[]) => loadCancellationOpening(...a),
  readConsultationStarts: vi.fn(),
}));
vi.mock("@/lib/booking/new-client-admission", async (orig) => ({ ...(await orig<Record<string, unknown>>()), getNewClientAdmissionMode: async () => ({ ok: true, mode: "waitlist" }) }));
import WaitlistOpeningPage from "@/app/(app)/waitlist/opening/[appointmentId]/page";
import { CancellationRecovery } from "@/components/waitlist/cancellation-recovery";

const ID = "33333333-3333-4333-8333-333333333333";
const as = (role: string) => session.mockResolvedValue({ studio: { id: "s", slug: "a", timezone: "America/Toronto" }, practitioner: { role, user_id: "u" } });
const page = async () => renderToStaticMarkup((await WaitlistOpeningPage({ params: Promise.resolve({ appointmentId: ID }) })) as ReactElement);
beforeEach(() => {
  for (const m of [session, createClient, readFreedTime, loadCancellationOpening]) m.mockReset();
  createClient.mockResolvedValue({});
});

describe("the cancelled time is owner only", () => {
  it("a team member gets the owner-only notice and nothing is read", async () => {
    as("practitioner");
    expect(await page()).toContain("Only studio owners can invite from the waitlist.");
    expect(await CancellationRecovery({ appointmentId: ID })).toBeNull();
    expect(createClient).not.toHaveBeenCalled();
    expect(readFreedTime).not.toHaveBeenCalled();
  });
  it("an appointment with no freed time adds nothing to its page", async () => {
    as("owner");
    for (const kind of ["none", "unavailable"]) {
      readFreedTime.mockResolvedValue({ kind });
      expect(await CancellationRecovery({ appointmentId: ID })).toBeNull();
    }
    expect(loadCancellationOpening).not.toHaveBeenCalled();
  });
  it("the review page tells a finished time apart from one it could not read", async () => {
    as("owner");
    readFreedTime.mockResolvedValue({ kind: "none" });
    expect(await page()).toContain("There is no freed time to fill here.");
    readFreedTime.mockResolvedValue({ kind: "unavailable" });
    const unread = await page();
    expect(unread).toContain("This appointment could not be loaded.");
    expect(unread).not.toMatch(/sent/i);
    readFreedTime.mockResolvedValue({ kind: "ok", freed: { appointmentId: ID, practitionerId: null, practitionerName: null, startsAt: "2027-01-05T19:00:00Z", endsAt: "2027-01-05T20:00:00Z" } });
    loadCancellationOpening.mockResolvedValue({ kind: "unavailable" });
    const html = await page();
    expect(html).toContain("The waitlist could not be checked.");
    expect(html).not.toContain("opening-counts");
    expect(html).not.toMatch(/sent/i);
  });
});
