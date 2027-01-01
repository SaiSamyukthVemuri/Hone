// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readOwnerDeliveryHistory } from "@/app/(app)/settings/integrations/text-messaging/delivery-actions";
import { OwnerDeliveryHistory } from "@/app/(app)/settings/integrations/text-messaging/OwnerDeliveryHistory";
import { deliveryGuidance, deliveryPage, type DeliveryAttempt } from "@/lib/sms/owner-delivery-history";

const mocks = vi.hoisted(() => ({ actor: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: mocks.actor }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: mocks.rpc }) }));

const studio = { id: "11111111-2222-4333-8444-555555555555" };
const practitioner = { role: "owner", active: true, user_id: "owner", studio_id: studio.id };
const row = (n: number): DeliveryAttempt => ({
  channel: "sms", purpose: "appointment_reminder_2h", status: "failed", reason: "carrier",
  attempted_at: "2027-01-02T05:10:19.832150Z", tie: "s" + n.toString(16).padStart(64, "0"),
});
const rows = Array.from({ length: 21 }, (_, i) => row(21 - i));

beforeEach(() => {
  mocks.actor.mockReset().mockResolvedValue({ studio, practitioner });
  mocks.rpc.mockReset().mockResolvedValue({ error: null, data: rows });
});
afterEach(() => { vi.unstubAllGlobals(); });

describe("read-only owner history", () => {
  it("uses the current owner’s session and passes a full-precision opaque keyset", async () => {
    const page = await readOwnerDeliveryHistory(studio.id, true, null);
    expect(page).toEqual({ items: rows.slice(0, 20), next: { at: row(2).attempted_at, key: row(2).tie } });
    mocks.rpc.mockResolvedValueOnce({ data: [row(1)], error: null });
    expect(await readOwnerDeliveryHistory(studio.id, true, page!.next)).toEqual({ items: [row(1)], next: null });
    expect(mocks.rpc).toHaveBeenLastCalledWith("owner_delivery_history", {
      p_studio_id: studio.id, p_before: row(2).attempted_at, p_tie: row(2).tie, p_attention: true,
    });
  });
  it("rejects stale studios, inactive users and staff before reading", async () => {
    expect(await readOwnerDeliveryHistory("other", false, null)).toBeNull();
    for (const patch of [{ active: false }, { role: "receptionist" }, { role: "practitioner" }, { user_id: "" }, { studio_id: "other" }]) {
      mocks.actor.mockResolvedValueOnce({ studio, practitioner: { ...practitioner, ...patch } });
      expect(await readOwnerDeliveryHistory(studio.id, false, null)).toBeNull();
    }
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it("does not turn unreadable states into an empty history", async () => {
    const cursor = { at: row(2).attempted_at, key: row(2).tie };
    for (const bad of [{ ...cursor, key: "x" }, { ...cursor, at: "2027-02-30T00:00:00.000000Z" }]) {
      expect(await readOwnerDeliveryHistory(studio.id, true, bad)).toBeNull();
    }
    expect(mocks.rpc).not.toHaveBeenCalled();
    mocks.rpc.mockResolvedValueOnce({ error: { code: "PGRST202" }, data: [] });
    expect(await readOwnerDeliveryHistory(studio.id, true, null)).toBeNull();
    mocks.rpc.mockRejectedValueOnce(new Error("offline"));
    expect(await readOwnerDeliveryHistory(studio.id, true, null)).toBeNull();
    expect(deliveryPage([], false, null)).toEqual({ items: [], next: null });
    for (const data of [null, {}, [null], [...rows, row(0)], [row(1), row(2)], [row(2), row(2)], [row(2)],
      [{ ...row(1), content: "private" }], [{ ...row(1), status: "delivered" }], [{ ...row(1), reason: "private" }],
      [{ ...row(1), channel: "email" }], [{ ...row(1), status: "bounced" }], [{ ...row(1), purpose: "appointment_postcare" }]]) {
      expect(deliveryPage(data, true, cursor)).toBeNull();
    }
  });
  it("preserves microseconds, ordinary skips, and separate invitation and acknowledgement purposes", () => {
    for (const purpose of ["waitlist_invitation", "waitlist_join_acknowledgement"] as const) {
      const attempt = { ...row(5), purpose, status: "skipped" as const, reason: "permission" as const,
        attempted_at: "2027-01-02T05:10:19.832149Z" };
      expect(deliveryPage([attempt], false, { key: row(1).tie, at: row(1).attempted_at })?.items).toEqual([attempt]);
      expect(deliveryGuidance(attempt)).toContain("permission");
      expect(deliveryGuidance(attempt)).toContain("Respect the client’s communication choices");
      expect(deliveryGuidance(attempt)).toContain("Email status can’t be matched");
    }
  });
  it("keeps texts separate from simultaneous email outcomes for the same purpose", () => {
    for (const purpose of ["appointment_confirmation", "appointment_reminder_2h", "appointment_reminder_24h",
      "appointment_reschedule", "appointment_cancellation", "waitlist_join_acknowledgement", "waitlist_invitation"] as const) {
      const text = { ...row(1), purpose, reason: null };
      for (const status of ["unknown", "claimed", "accepted", "delivered", "bounced"] as const) {
        const email = { ...text, tie: "e" + "0".repeat(64), channel: "email", status };
        const page = deliveryPage([text, email], false, null);
        expect(page?.items).toEqual([text, email]);
        const advice = deliveryGuidance(page!.items[0]!);
        expect(advice).toEqual(deliveryGuidance(text));
        expect(advice).toContain(purpose.startsWith("waitlist_") ? "current waitlist entry" : "current appointment");
        expect(advice).toContain("Email status can’t be matched to this text");
        expect(advice).toContain("Don’t resend this message");
        expect(advice).not.toContain(status);
      }
    }
  });
  it("never suggests a second delivery for a pending, lost or blocked handoff", () => {
    const email = { ...row(1), channel: "email" as const, reason: null, tie: "e" + "0".repeat(64) };
    for (const status of ["unknown", "claimed", "delivery_delayed"] as const) {
      const advice = deliveryGuidance({ ...email, status });
      expect(advice).toContain("may still arrive");
      expect(advice).toContain("Don’t send another copy");
      expect(advice).not.toContain("text");
    }
    for (const status of ["refused", "failed", "bounced", "suppressed"] as const) {
      const advice = deliveryGuidance({ ...email, status });
      expect(advice).toContain("email address and contact preferences");
      expect(advice).toContain("Don’t resend this email");
    }
    for (const status of ["unknown", "claimed"] as const) {
      const advice = deliveryGuidance({ ...row(1), status, reason: null });
      expect(advice).toContain("Don’t send another copy");
      expect(advice).toContain("Email status can’t be matched");
    }
  });
  it("accepts only email states for waitlist and appointment move mail", () => {
    for (const purpose of ["appointment_reschedule", "waitlist_invitation", "waitlist_join_acknowledgement"]) {
      const email = { ...row(1), tie: "e" + "0".repeat(64), purpose, status: "bounced", channel: "email", reason: null };
      expect(deliveryPage([email], true, null)?.items).toEqual([email]);
      expect(deliveryPage([{ ...email, status: "undelivered" }], true, null)).toBeNull();
    }
  });
  it("does not replace the new filter with a late reply or misreport an outage as success", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    const click = async (label: string) => {
      const button = Array.from(host.querySelectorAll("button")).find(el => el.textContent === label);
      expect(button).toBeDefined();
      await act(async () => button!.click());
    };
    let release!: () => void;
    mocks.rpc.mockImplementationOnce(() => new Promise(resolve => {
      release = () => resolve({ error: null, data: [row(1)] });
    }));
    try {
      await act(async () => root.render(createElement(OwnerDeliveryHistory, { studioId: studio.id, timezone: "UTC" })));
      expect(mocks.rpc).not.toHaveBeenCalled();
      await act(async () => {
        host.querySelector("details")!.open = true;
        await new Promise(resolve => setTimeout(resolve, 5));
      });
      expect(host.textContent).toContain("Loading delivery history");
      mocks.rpc.mockResolvedValueOnce({ data: [{ ...row(1), status: "accepted", reason: null }], error: null });
      await click("All attempts");
      await act(async () => release());
      expect(host.querySelector("li")?.textContent).toContain("Accepted");
      expect(host.textContent).not.toContain("A US carrier");
      expect(host.textContent).toContain("can’t match texts to emails, even at the same time");
      expect(host.textContent).toContain("Always respect opt-outs");
      mocks.rpc.mockResolvedValueOnce({ data: [
        { ...row(1), status: "undelivered" },
        { ...row(1), channel: "email", reason: null, status: "unknown", tie: "e" + "0".repeat(64) },
      ], error: null });
      await click("Refresh");
      const attempts = host.querySelectorAll("li");
      expect(attempts).toHaveLength(2);
      expect(attempts[0]?.textContent).toContain("Email status can’t be matched");
      expect(attempts[0]?.textContent).toContain("A US carrier blocked");
      expect(attempts[1]?.textContent).toContain("Don’t send another copy");
      expect(host.querySelector("li button, li a")).toBeNull();
      expect(host.innerHTML).not.toContain(row(1).tie);
      expect(host.innerHTML).not.toContain(studio.id);
      mocks.rpc.mockRejectedValueOnce(new Error("unavailable"));
      await click("Needs attention");
      expect(host.querySelector('[role="alert"]')?.textContent).toContain("couldn’t load");
      expect(host.querySelector("li")).toBeNull();
      await click("Try again");
      expect(host.querySelectorAll("li")).toHaveLength(20);
      expect(host.textContent).toContain("A US carrier");
      mocks.rpc.mockResolvedValueOnce({ data: [row(1)], error: null });
      await click("Older attempts");
      expect(host.querySelectorAll("li")).toHaveLength(1);
      await click("Newer attempts");
      expect(host.querySelectorAll("li")).toHaveLength(20);
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });
});
