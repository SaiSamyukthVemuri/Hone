import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { buildWaitlistAnalytics } from "@/lib/business-analytics/waitlist-model";
import type { WaitlistRead } from "@/lib/business-analytics/server/waitlist-read";
import type { WindowCapacityResult } from "@/app/(app)/settings/waitlist/window-capacity-actions";

vi.mock("@/components/pending-link", () => ({ PendingLink: ({ href, className, children }: { href: string; className: string; children: string }) => createElement("a", { href, className }, children) }));
vi.mock("@/components/pending-button", () => ({ PendingButton: ({ children, disabled }: { children: string; disabled?: boolean }) => createElement("button", { type: "submit", disabled }, children) }));
import { WaitlistScreen } from "@/app/(app)/financials/analytics/waitlist-screen";
const view = () => buildWaitlistAnalytics({ now: new Date("2026-11-22T12:00:00Z"), timezone: "America/Toronto", periodStartIso: "2026-10-23T12:00:00Z", command: null, outcomes: { total: 7, declined: 1, linkUsed: 1, expiredRecorded: 1, deadlinePassed: 1, released: 1, open: 2 }, pool: { total: 5, waiting: 3, claimed: 1, invited: 1, agedCount: 5, medianDays: 12, longestDays: 31 }, delivery: { accepted: 4, refused: 1, unknown: 1, unrecorded: 1 } });
const read = (): Extract<WaitlistRead, { access: "granted" }> => ({ access: "granted", view: view(), services: [{ id: "consult", name: "First consultation" }], servicesAvailable: true, params: { days: 14, serviceId: "consult", notices: [] } });
const render = (r = read(), capacity: WindowCapacityResult | null = { ok: true, fit: 5, outstanding: 2, open: 3, outstandingScope: "window" }) => renderToStaticMarkup(createElement(WaitlistScreen, { read: r, capacity }));
const text = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
describe("Waitlist Analytics uses the existing tabs and factual presentation", () => {
  it("renders a failed capacity read without an invite recommendation", () => {
    const plain = text(render(read(), { ok: false })); expect(plain).toContain("No invitation count is suggested."); expect(plain).toContain("Consultations that fit Not available");
  });
  it("unknown pool and service lists are words rather than zeros or eligible invitations", () => {
    const r = read(); r.view.pool = null; r.services = []; r.servicesAvailable = false; r.params.serviceId = null;
    const plain = text(render(r, null)); expect(plain).toContain("Active waitlist Not available"); expect(plain).toContain("consultation service list could not be read");
  });
  it("no entry has a known join date: waits are Not available, never zero, and the counts remain", () => {
    const r = read(); r.view.pool = { total: 3, waiting: 2, claimed: 0, invited: 1, agedCount: 0, medianDays: null, longestDays: null };
    const plain = text(render(r));
    expect(plain).toContain("Median wait Not available"); expect(plain).toContain("Longest wait Not available");
    expect(plain).not.toMatch(/(?:Median|Longest) wait 0/); expect(plain).toContain("Active waitlist 3"); expect(plain).toContain("3 entries have no recorded join date");
  });
});
