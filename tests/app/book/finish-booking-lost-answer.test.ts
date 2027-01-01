import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  session: null as null | Record<string, unknown>,
  hold: null as null | Record<string, unknown>,
  cookie: "raw-token" as string | undefined,
  intakes: 0, signatures: 0, appointments: 0,
  loseBooking: false, unreadable: "", overlapping: false,
  appointment: "confirmed", portal: null as null | { studioId: string; clientId: string },
}));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: () => (db.cookie ? { value: db.cookie } : undefined), set: vi.fn() }),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => { throw new Error(`redirect:${to}`); },
  notFound: () => { throw new Error("not found"); },
}));
vi.mock("@/lib/booking/queries", () => ({
  getStudioBySlug: async (slug: string) => ({ id: slug === "test-studio" ? "studio" : "elsewhere", name: "Test studio", timezone: "America/Toronto", booking_steps_v6_enabled: true }),
}));
vi.mock("@/lib/clients/preferred-name-read", () => ({ preferredNameColumn: () => "", readWithPreferredName: async () => ({ data: null, error: null }) }));
vi.mock("@/lib/portal/queries", () => ({ getPortalBookingQuote: async () => ({ ok: true, serviceName: "Visit", dueLine: "Nothing is charged today." }) }));
vi.mock("@/lib/booking/first-booking-sms", () => ({ firstBookingSmsFingerprint: async () => null }));
vi.mock("@/lib/intake/queries", () => ({ openIntakeForInlineView: async () => null }));
vi.mock("@/lib/intake/load-for-token", () => ({ loadIntakeForToken: async () => null }));
vi.mock("@/app/portal/PortalNotifications", () => ({ PortalNotifications: () => null }));
vi.mock("@/app/portal/logout/actions", () => ({ portalSwitchAction: async () => undefined }));
vi.mock("@/app/(app)/NavigationProgress", () => ({ NavigationProgress: () => null }));
vi.mock("@/app/book/[slug]/visit/finish/FinishSign", () => ({ FinishSign: () => "THE FORM" }));
vi.mock("@/lib/portal/session", () => ({
  getCurrentPortalSession: async () => db.portal,
  requirePortalSessionForAction: async (error: string) => ({ ok: false, code: "session_expired", error }),
}));
vi.mock("@/lib/supabase/admin-server", async () => {
  const { hashToken } = await import("@/lib/portal/tokens");
  const table = (name: string) => {
    const keep: Array<(r: Record<string, unknown>) => boolean> = [];
    const row = () => {
      const r = name === "client_portal_sessions" ? db.session : name === "public_booking_holds" ? db.hold
        : name === "appointments" ? { id: "appointment-1", studio_id: "studio", client_id: "client", status: db.appointment } : null;
      return r && keep.every((k) => k(r)) ? r : null;
    };
    const q: Record<string, unknown> = {};
    Object.assign(q, {
      select: () => q,
      eq: (c: string, v: unknown) => { keep.push((r) => (c === "session_token_hash" ? hashToken("raw-token") === v : r[c] === v)); return q; },
      is: (c: string, v: unknown) => { keep.push((r) => (r[c] ?? null) === v); return q; },
      not: (c: string, _op: string, v: unknown) => { keep.push((r) => (r[c] ?? null) !== v); return q; },
      gt: (c: string, v: string) => { keep.push((r) => String(r[c]) > v); return q; },
      maybeSingle: async () => (db.unreadable === name ? { data: null, error: { code: "57014" } } : { data: row(), error: null }),
    });
    return q;
  };
  return { createAdminClient: () => ({ from: table }) };
});
vi.mock("@/lib/booking/required-steps", () => ({
  loadPendingBookingSteps: async () => ({ ok: true, steps: {
    intake: false, card: false,
    consents: db.signatures === 0 ? [{ id: "treatment", form_type: "treatment_consent", templateHash: "hash", version: 1 }] : [],
  } }),
}));
vi.mock("@/lib/consent/sign-consent-form", () => ({ recordConsentSignature: async () => { db.signatures += 1; return { ok: true }; } }));
vi.mock("@/app/intake/[token]/actions", () => ({ submitBookingIntakeAction: async () => { db.intakes += 1; return { ok: true }; } }));
// What the real booking does once it has committed: the hold is used up and the first-visit session is revoked.
vi.mock("@/app/portal/rebook-actions", () => ({
  bookAnotherAppointmentAction: async () => {
    if (db.overlapping) {
      db.appointments += 1;
      Object.assign(db.hold!, { consumed_at: new Date().toISOString(), appointment_id: "appointment-1" });
      Object.assign(db.session!, { revoked_at: new Date().toISOString() });
    }
    if (db.hold!.consumed_at) return { ok: false, code: "hold_expired", error: "Your reserved time has ended. Please choose a time again." };
    db.appointments += 1;
    Object.assign(db.hold!, { consumed_at: new Date().toISOString(), appointment_id: "appointment-1" });
    Object.assign(db.session!, { revoked_at: new Date().toISOString() });
    if (db.loseBooking) throw new TypeError("Failed to fetch");
    return { ok: true, appointmentId: "appointment-1" };
  },
}));

import { renderToStaticMarkup } from "react-dom/server";
import { finishBookingAction } from "@/app/book/[slug]/visit/finish/actions";
import FinishPage from "@/app/book/[slug]/visit/finish/page";

const HOLD = "11111111-1111-4111-8111-111111111111";
const later = () => new Date(Date.now() + 60 * 60_000).toISOString();
function form() {
  const f = new FormData();
  f.set("holdId", HOLD);
  f.set("signature_name", "Synthetic Client");
  f.set("policy_accepted", "true");
  f.set("accuracy_confirmed", "true");
  f.append("template", "treatment:hash");
  f.set("agree_treatment", "true");
  return f;
}

const openPage = async (slug = "test-studio", hold = HOLD) =>
  renderToStaticMarkup(await FinishPage({ params: Promise.resolve({ slug }), searchParams: Promise.resolve({ hold }) }));

beforeEach(() => {
  Object.assign(db, { appointment: "confirmed", portal: null, cookie: "raw-token", intakes: 0, signatures: 0, appointments: 0, loseBooking: false, unreadable: "", overlapping: false });
  db.session = {
    id: "session-1", studio_id: "studio", client_id: "client", booking_hold_id: HOLD, expires_at: later(), revoked_at: null, scope: "booking",
    client: { id: "client", studio_id: "studio", archived_at: null, first_visit_isolated_at: "2026-12-01T00:00:00Z" },
  };
  db.hold = { id: HOLD, studio_id: "studio", client_id: "client", service_id: "service", practitioner_id: null, starts_at: later(), ends_at: later(), expires_at: later(), released_at: null, consumed_at: null, appointment_id: null };
});

describe("a first visit whose confirmation never arrived", () => {
  it("control: one press books once", async () => {
    expect(await finishBookingAction(form())).toMatchObject({ ok: true });
    expect(db).toMatchObject({ signatures: 1, appointments: 1 });
  });

  it("pressing again says that the visit is booked, and signs and books nothing more", async () => {
    db.loseBooking = true;
    await expect(finishBookingAction(form())).rejects.toThrow();
    const again = await finishBookingAction(form());
    expect(again).toMatchObject({ ok: false, alreadyBooked: true });
    expect((again as { error: string }).error).toMatch(/already booked/);
    expect(db).toMatchObject({ signatures: 1, appointments: 1 });
  });

  it("a press that overlaps the one that booked says that the visit is booked", async () => {
    db.overlapping = true;
    expect(await finishBookingAction(form())).toMatchObject({ ok: false, alreadyBooked: true });
    expect(db.appointments).toBe(1);
  });

  it("an unanswered check never says that the session or time ended", async () => {
    Object.assign(db.hold!, { consumed_at: new Date().toISOString(), appointment_id: "appointment-1" });
    db.session!.revoked_at = new Date().toISOString();
    db.unreadable = "public_booking_holds";
    expect(await finishBookingAction(form())).toMatchObject({ ok: false, error: "We couldn't check your booking just now. Please press the same button again." });
    expect(db).toMatchObject({ signatures: 0, appointments: 0 });
  });

  it("a time that really ended is still reported as ended", async () => {
    Object.assign(db.hold!, { expires_at: "2026-01-01T00:00:00Z" });
    const out = await finishBookingAction(form());
    expect(out).toMatchObject({ ok: false, error: "Your reserved time has ended. Please choose a time again." });
    expect(out).not.toHaveProperty("alreadyBooked");
  });

  it.each([
    ["another browser", () => { db.cookie = undefined; }],
    ["another reserved time", () => { db.session!.booking_hold_id = "22222222-2222-4222-8222-222222222222"; }],
    ["another client", () => { db.session!.client_id = "someone-else"; }],
    ["another studio", () => { db.session!.studio_id = "elsewhere"; }],
    ["an old session", () => { db.session!.expires_at = "2026-01-01T00:00:00Z"; }],
  ])("%s learns nothing about the booking", async (_who, change) => {
    Object.assign(db.hold!, { consumed_at: new Date().toISOString(), appointment_id: "appointment-1" });
    db.session!.revoked_at = new Date().toISOString();
    change();
    const out = await finishBookingAction(form());
    expect(out).toMatchObject({ ok: false, error: "Your session has ended. Please sign in again to finish booking." });
    expect(out).not.toHaveProperty("alreadyBooked");
  });
});

describe("reloading the page after the answer got lost", () => {
  const usedUp = () => {
    Object.assign(db.hold!, { consumed_at: new Date().toISOString(), appointment_id: "appointment-1" });
    db.session!.revoked_at = new Date().toISOString();
  };
  const signedIn = (clientId = "client") => { db.portal = { studioId: "studio", clientId }; db.cookie = undefined; };

  it("control: an open reserved time shows the form", async () => {
    expect(await openPage()).toContain("THE FORM");
  });

  it("a first visit reads that it is booked, with no way to choose a time again", async () => {
    db.loseBooking = true;
    await expect(finishBookingAction(form())).rejects.toThrow();
    const html = await openPage();
    expect(html).toContain("Your visit is booked");
    expect(html).not.toContain("Choose a time");
  });

  it("a client signed in to the portal reads that it is booked", async () => {
    usedUp();
    signedIn();
    const html = await openPage();
    expect(html).toContain("Your visit is booked");
    expect(html).not.toContain("Choose a time");
  });

  it("a reserved time that really ended still says so", async () => {
    signedIn();
    db.hold!.expires_at = "2026-01-01T00:00:00Z";
    const html = await openPage();
    expect(html).toContain("Your reserved time has ended");
    expect(html).not.toContain("Your visit is booked");
  });

  it("a session that ended without a booking goes back to the start of booking", async () => {
    db.session!.revoked_at = new Date().toISOString();
    await expect(openPage()).rejects.toThrow("redirect:/book/test-studio");
  });

  it.each(["cancelled", "no_show", "completed"])("a %s visit is not called booked", async (status) => {
    usedUp();
    db.appointment = status;
    await expect(openPage()).rejects.toThrow("redirect:/book/test-studio");
    signedIn();
    expect(await openPage()).toContain("Your reserved time has ended");
  });

  it("a check that cannot be read never says that the time ended", async () => {
    usedUp();
    db.unreadable = "public_booking_holds";
    await expect(openPage()).rejects.toThrow("already_booked_read_failed");
  });

  it.each([
    ["another browser", () => { db.cookie = undefined; }],
    ["another reserved time", () => { db.session!.booking_hold_id = "22222222-2222-4222-8222-222222222222"; }],
    ["another client", () => { db.session!.client_id = "someone-else"; }],
    ["an old session", () => { db.session!.expires_at = "2026-01-01T00:00:00Z"; }],
  ])("%s learns nothing about the booking", async (_who, change) => {
    usedUp();
    change();
    await expect(openPage()).rejects.toThrow("redirect:/book/test-studio");
  });

  it("another studio's page says nothing about the booking", async () => {
    usedUp();
    await expect(openPage("other-studio")).rejects.toThrow("redirect:/book/other-studio");
  });

  it("another client signed in to the portal with this link reads only that the time ended", async () => {
    usedUp();
    signedIn("someone-else");
    const html = await openPage();
    expect(html).toContain("Your reserved time has ended");
    expect(html).not.toContain("Your visit is booked");
  });
});
