import { describe, expect, it } from "vitest";
import { notificationTarget, type NotificationTarget, type StoredNotification } from "@/lib/notifications/destination";
import { TEXTING_HREF } from "@/lib/sms/texting-overview";
import type { PractitionerNotificationEventType } from "@/lib/types/database";

const A = "00000000-0000-4000-8000-00000000000a";
const C = "00000000-0000-4000-8000-00000000000c";
const X = "00000000-0000-4000-8000-0000000000ff";
const AT = "2026-12-24T10:00:00Z";
const row = (event_type: string, over: Partial<StoredNotification> = {}): StoredNotification => ({ event_type, appointment_id: null, client_id: null, href: null, dedupe_key: null, created_at: AT, ...over });

const TABLE: Record<PractitionerNotificationEventType, [Partial<StoredNotification>, NotificationTarget]> = {
  new_booking: [{ appointment_id: A, client_id: C }, { kind: "appointment", appointmentId: A, followMoves: false }],
  appointment_cancelled: [{ appointment_id: A, client_id: C }, { kind: "appointment", appointmentId: A, followMoves: false }],
  appointment_rescheduled: [{ appointment_id: A, client_id: C }, { kind: "appointment", appointmentId: A, followMoves: true }],
  intake_submitted: [{ client_id: C, href: `/clients/${C}/intake?intake=${X}` }, { kind: "intake", clientId: C, intakeId: X, submittedBy: AT }],
  card_added: [{ client_id: C }, { kind: "client_billing", clientId: C }],
  card_replaced: [{ client_id: C }, { kind: "client_billing", clientId: C }],
  waitlist_offer_declined: [{ dedupe_key: `waitlist-decline:${X}` }, { kind: "waitlist_reply", invitationId: X, followUpId: null }],
  waitlist_withdrawal_requested: [{ dedupe_key: `waitlist-withdrawal:${X}` }, { kind: "waitlist_reply", invitationId: null, followUpId: X }],
  texting_ready: [{ href: TEXTING_HREF }, { kind: "page", href: TEXTING_HREF }],
  texting_needs_changes: [{ href: TEXTING_HREF }, { kind: "page", href: TEXTING_HREF }],
  texting_update: [{ href: TEXTING_HREF }, { kind: "page", href: TEXTING_HREF }],
};

describe("every notification type has a destination", () => {
  it.each(Object.entries(TABLE))("%s", (type, [stored, target]) => {
    expect(notificationTarget(row(type, stored))).toEqual(target);
    expect(notificationTarget(row(type, { ...stored, href: stored.href ?? `/clients/${C}` })), "an old, broader link never wins over the record").toEqual(target);
  });

  it.each(Object.keys(TABLE).filter((type) => !type.startsWith("texting_")))("%s without a record opens its own details, never an old dead link", (type) => {
    expect(notificationTarget(row(type))).toEqual({ kind: "details" });
    expect(notificationTarget(row(type, { href: `/calendar/${A}` }))).toEqual({ kind: "gone" });
  });

  it("an old intake row without the intake id asks for the one submitted by then", () => {
    expect(notificationTarget(row("intake_submitted", { client_id: C, href: `/clients/${C}` }))).toEqual({ kind: "intake", clientId: C, intakeId: null, submittedBy: AT });
  });

  it("a key of another shape is not taken for an id", () => {
    for (const dedupe_key of ["waitlist-decline:", `waitlist-withdrawal:${X}`, `waitlist-decline:${X},id.neq.x`]) {
      expect(notificationTarget(row("waitlist_offer_declined", { dedupe_key, href: "/waitlist" }))).toEqual({ kind: "gone" });
    }
  });
});

describe("a type this version does not know", () => {
  it("opens its record, then a safe page inside Hone, then its details", () => {
    expect(notificationTarget(row("later", { appointment_id: A, client_id: C }))).toEqual({ kind: "appointment", appointmentId: A, followMoves: false });
    expect(notificationTarget(row("later", { client_id: C }))).toEqual({ kind: "client", clientId: C });
    expect(notificationTarget(row("later", { href: "/settings/sounds" }))).toEqual({ kind: "page", href: "/settings/sounds" });
    expect(notificationTarget(row("later", { href: `/calendar/${A}` }))).toEqual({ kind: "gone" });
    expect(notificationTarget(row("constructor"))).toEqual({ kind: "details" });
  });

  it.each(["https://elsewhere.example", "//elsewhere.example", "/\\elsewhere.example", "javascript:alert(1)", "/a b"])("never leaves Hone: %s", (href) => {
    expect(notificationTarget(row("later", { href }))).toEqual({ kind: "details" });
  });
});
