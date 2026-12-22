// @vitest-environment jsdom
import { act, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const readFreedTime = vi.fn();
const loadCancellationOpening = vi.fn();
const invite = vi.fn();
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", async (orig) => ({ ...(await orig<Record<string, unknown>>()), useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }), usePathname: () => "/waitlist" }));
vi.mock("@/app/(app)/waitlist/opening/[appointmentId]/actions", () => ({ inviteForOpeningAction: (...a: unknown[]) => invite(...a) }));
vi.mock("@/app/(app)/settings/waitlist/window-capacity-actions", () => ({ estimateWindowCapacityAction: async () => ({ ok: false }) }));
vi.mock("@/lib/supabase/queries", () => ({
  requirePractitionerWithStudio: async () => ({ studio: { id: "s", slug: "a", timezone: "America/Toronto" }, practitioner: { role: "owner", user_id: "u" } }),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/waitlist/cancellation-opening-read", () => ({
  readFreedTime: (...a: unknown[]) => readFreedTime(...a),
  loadCancellationOpening: (...a: unknown[]) => loadCancellationOpening(...a),
}));
vi.mock("@/lib/booking/new-client-admission", async (orig) => ({ ...(await orig<Record<string, unknown>>()), getNewClientAdmissionMode: async () => ({ ok: true, mode: "waitlist" }) }));
import WaitlistOpeningPage from "@/app/(app)/waitlist/opening/[appointmentId]/page";
import { buildCancellationOpening } from "@/lib/waitlist/cancellation-opening";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const ID = "33333333-3333-4333-8333-333333333333";
const day = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
const freed = { appointmentId: ID, practitionerId: null, practitionerName: null, startsAt: `${day}T19:00:00Z`, endsAt: `${day}T20:00:00Z` };
const opening = buildCancellationOpening({
  freed, timeZone: "America/Toronto", beyondRange: false, timeIsOpen: false,
  services: [{ id: "s1", name: "Consultation", modality: "consultation", minutes: 30, starts: [{ start: freed.startsAt, end: `${day}T19:30:00Z` }] }],
  people: [{ entryId: "e1", name: "Person One", joinedAt: null, status: "waiting", dayPreference: null, needsReview: false }],
});
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const show = async () => {
  const el = (await WaitlistOpeningPage({ params: Promise.resolve({ appointmentId: ID }) })) as ReactElement;
  await act(async () => root.render(el));
};
beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn() as never;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  readFreedTime.mockReset().mockResolvedValue({ kind: "ok", freed });
  loadCancellationOpening.mockReset().mockResolvedValue({ kind: "ok", opening });
  invite.mockReset().mockResolvedValue({ outcome: { state: "committed", expiresAt: `${day}T00:00:00Z`, delivery: "accepted" } });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it.each([
  ["the waitlist cannot be read", () => loadCancellationOpening.mockResolvedValue({ kind: "unavailable" }), "The waitlist could not be checked."],
  ["the appointment cannot be read", () => readFreedTime.mockResolvedValue({ kind: "unavailable" }), "This appointment could not be loaded."],
  ["the time has passed", () => readFreedTime.mockResolvedValue({ kind: "none" }), "There is no freed time to fill here."],
])("the created invitation stays on screen when the refresh after it finds %s", async (_, arrange, message) => {
  await show();
  const details = host.querySelector("li[data-entry-id] details") as HTMLDetailsElement;
  await act(async () => { details.open = true; details.dispatchEvent(new Event("toggle")); });
  const form = host.querySelector("li[data-entry-id] form") as HTMLFormElement;
  await act(async () => form.requestSubmit());
  expect(invite).toHaveBeenCalledTimes(1);
  const notice = () => host.querySelector('[data-testid="invite-outcome"][data-invitation-exists="true"]')?.textContent ?? "";
  expect(notice()).toContain("Person One");
  arrange();
  await show();
  expect(host.textContent).toContain(message);
  expect(host.textContent).not.toContain("Nothing was sent");
  expect(notice()).toContain("Person One");
});
