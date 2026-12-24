import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { emailBookingReference } from "@/lib/email/booking-reference";
import { TEMPLATES } from "@/lib/email/render/registry";
import { plainTextPreview, simulatedPreview } from "./helpers/email-preview";
const sent = vi.hoisted(() => [] as Array<{ subject: string; html: string; text: string }>);
const recipients = vi.hoisted(() => [] as string[]);
const selects = vi.hoisted(() => [] as string[]);
const snapshot = vi.hoisted(() => ({ published: null as unknown }));
const missing = vi.hoisted(() => ({ column: null as string | null }));
vi.mock("@/lib/email/render/published-snapshot", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/email/render/published-snapshot")>();
  return { ...real, readPublishedSnapshot: async () => snapshot.published ?? real.INACTIVE_SNAPSHOT };
});
vi.mock("@/lib/email/send-appointment", () => ({
  sendEmailSafely: async (opts: { to: string; subject: string; html: string; text: string }) => {
    recipients.push(opts.to);
    sent.push({ subject: opts.subject, html: opts.html, text: opts.text });
    return { ok: true, messageId: "synthetic" };
  },
}));
vi.mock("@/lib/booking/tokens", () => ({ generateCancellationToken: () => "tok_SYNTH" }));
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: async () => {} }));
import {
  buildAppointmentMovedEmail,
  notifyAppointmentMoved,
  type MoveNotificationKind,
} from "@/lib/email/notify-appointment-moved";
const KINDS: MoveNotificationKind[] = ["moved", "reassigned", "moved_and_reassigned"];
const ADDRESS = "100 Synthetic Avenue, Suite 2, Toronto ON";
function build(kind: MoveNotificationKind, studioAddress?: string | null) {
  return buildAppointmentMovedEmail({
    kind,
    studioName: "Synthetic Studio",
    ...(studioAddress === undefined ? {} : { studioAddress }),
    serviceName: "Synthetic Consultation",
    startsAt: new Date("2031-03-04T20:45:00Z"),
    timezone: "America/Toronto",
    practitionerName: "Synthetic Practitioner",
    manageUrl: "https://hone.care/manage/tok_SYNTH",
    rescheduleUrl: "https://hone.care/reschedule/tok_SYNTH",
    bookingReference: "REF-SYNTH",
  });
}
describe.each(KINDS)("appointment moved email (%s): the studio address", (kind) => {
  it("appears in the html and text bodies, under the appointment details", () => {
    const { html, text } = build(kind, ADDRESS);
    const details = html.indexOf("Synthetic Consultation");
    const address = html.indexOf(ADDRESS);
    const change = html.indexOf("Need to make a change?");
    expect(details).toBeGreaterThan(-1);
    expect(address).toBeGreaterThan(details);
    expect(change).toBeGreaterThan(address);
    expect(text).toContain(`\n\n${ADDRESS}\n`);
    expect(text.indexOf(ADDRESS)).toBeGreaterThan(text.indexOf("Synthetic Consultation"));
    expect(text.indexOf(ADDRESS)).toBeLessThan(text.indexOf("Booking reference:"));
  });
  it("stays out of the subject and the preview window", () => {
    const { subject, html, text } = build(kind, ADDRESS);
    expect(subject).not.toContain("Synthetic Avenue");
    expect(simulatedPreview(html)).not.toContain("Synthetic Avenue");
    expect(plainTextPreview(text)).not.toContain("Synthetic Avenue");
  });
});
describe.each(KINDS.slice(0, 1))("appointment moved email (%s): the studio address", (kind) => {
  it("is escaped in the html", () => {
    const { html, text } = build(kind, `1 <b>Bold</b> & "Quoted" St`);
    expect(html).toContain("1 &lt;b&gt;Bold&lt;/b&gt; &amp; &quot;Quoted&quot; St");
    expect(html).not.toContain("<b>Bold</b>");
    expect(text).toContain(`1 <b>Bold</b> & "Quoted" St`);
  });
  it.each([null, "", "   "])("absent (%j) leaves the email exactly as it is without one", (blank) => {
    expect(build(kind, blank)).toEqual(build(kind));
  });
  it("is trimmed", () => {
    expect(build(kind, `  ${ADDRESS}  `)).toEqual(build(kind, ADDRESS));
  });
});
function admin(address: string | null, over: { client?: Record<string, unknown>; studio?: Record<string, unknown>; practitioner?: Record<string, unknown> } = {}) {
  const row = {
    id: "appt",
    starts_at: "2031-03-04T20:45:00Z",
    client: { name: "Synthetic Client", email: "client@synthetic.invalid", ...over.client },
    service: { name: "Synthetic Consultation" },
    studio: {
      name: "Synthetic Studio",
      timezone: "America/Toronto",
      address,
      owner_email: null,
      postcare_contact_email: null,
      ...over.studio,
    },
    practitioner: { display_name: "Synthetic Practitioner", ...over.practitioner },
  };
  let cols = "";
  const chain = {
    select: (c: string) => {
      selects.push(c);
      cols = c;
      return chain;
    },
    eq: () => chain,
    maybeSingle: async () =>
      missing.column && cols.includes(missing.column)
        ? { data: null, error: { code: "42703", message: `column studios_1.${missing.column} does not exist` } }
        : { data: row, error: null },
  };
  return { from: () => chain } as never;
}
describe("notifyAppointmentMoved: the sender reads and passes the studio address", () => {
  beforeEach(() => {
    sent.length = 0;
    selects.length = 0;
    snapshot.published = null;
    missing.column = null;
  });
  it("selects studios.address with the moved appointment", async () => {
    await notifyAppointmentMoved(admin(ADDRESS), {
      appointmentId: "appt",
      studioId: "studio",
      appOrigin: "https://hone.care",
    });
    expect(selects.join(" ")).toMatch(/studio:studios\([^)]*\baddress\b[^)]*\)/);
  });
  it.each(KINDS)("%s: the sent email carries the address", async (kind) => {
    const status = await notifyAppointmentMoved(admin(ADDRESS), {
      appointmentId: "appt",
      studioId: "studio",
      appOrigin: "https://hone.care",
      resultKind: kind,
    });
    expect(status).toBe("sent");
    expect(sent[0].html).toContain(ADDRESS);
    expect(sent[0].text).toContain(ADDRESS);
  });
  it("a studio with no address sends the email it sends today", async () => {
    await notifyAppointmentMoved(admin(null), {
      appointmentId: "appt",
      studioId: "studio",
      appOrigin: "https://hone.care",
    });
    const withNone = sent[0];
    expect(withNone.text).not.toContain("Synthetic Avenue");
    const expected = buildAppointmentMovedEmail({
      kind: "moved",
      studioName: "Synthetic Studio",
      serviceName: "Synthetic Consultation",
      startsAt: new Date("2031-03-04T20:45:00Z"),
      timezone: "America/Toronto",
      practitionerName: "Synthetic Practitioner",
      manageUrl: "https://hone.care/manage/tok_SYNTH",
      rescheduleUrl: "https://hone.care/reschedule/tok_SYNTH",
      bookingReference: emailBookingReference("appt"),
    });
    expect(withNone.html).toBe(expected.html);
  });
});
describe("notifyAppointmentMoved: which address gets the email", () => {
  const input = { appointmentId: "appt", studioId: "studio", appOrigin: "https://hone.care" };
  beforeEach(() => {
    recipients.length = 0;
    selects.length = 0;
    snapshot.published = null;
    missing.column = null;
  });
  it("a client whose address is still pending is emailed there", async () => {
    expect(await notifyAppointmentMoved(admin(ADDRESS, { client: { email: null, pending_email: "pending@synthetic.invalid" } }), input)).toBe("sent");
    expect(recipients).toEqual(["pending@synthetic.invalid"]);
    expect(selects.join(" ")).toMatch(/client:clients\([^)]*\bpending_email\b[^)]*\)/);
  });
  it("a confirmed address wins over a pending one, and no address sends nothing", async () => {
    await notifyAppointmentMoved(admin(ADDRESS, { client: { pending_email: "pending@synthetic.invalid" } }), input);
    expect(recipients).toEqual(["client@synthetic.invalid"]);
    expect(await notifyAppointmentMoved(admin(ADDRESS, { client: { email: null, pending_email: null } }), input)).toBe("skipped");
    expect(recipients).toHaveLength(1);
  });
});
describe("notifyAppointmentMoved: published wording", () => {
  beforeEach(() => {
    sent.length = 0;
    selects.length = 0;
  });
  function publish(body: string, field: string) {
    const content = TEMPLATES.appointment_rescheduled.defaultContent();
    const [hero, ...rest] = content.sections;
    content.sections = [hero!, { id: "facts", kind: "text", title: [], body: [{ type: "paragraph", children: [{ type: "text", text: body }, { type: "field", key: field as never }] }] } as never, ...rest];
    snapshot.published = { activated: true, version: 3, content, override: null, branding: null, logoUrl: null };
  }
  it("greets the client by their preferred name", async () => {
    publish("Hello ", "client.firstName");
    await notifyAppointmentMoved(admin(ADDRESS, { client: { preferred_name: "Fern" } }), { appointmentId: "appt", studioId: "studio", appOrigin: "https://hone.care" });
    expect(sent[0]!.text).toContain("Hello Fern");
  });
  it("shows the time the appointment had before the move", async () => {
    snapshot.published = { activated: true, version: 3, content: null, override: null, branding: null, logoUrl: null };
    await notifyAppointmentMoved(admin(ADDRESS), { appointmentId: "appt", studioId: "studio", appOrigin: "https://hone.care", previousStartsAt: "2031-03-02T15:00:00Z" });
    expect(sent[0]!.text).toMatch(/Previously: Sunday, March 2, 2031 at 10:00\s?AM/);
  });

  describe("a move that also changes the practitioner", () => {
    const send = (over: Parameters<typeof admin>[1] = {}) =>
      notifyAppointmentMoved(admin(ADDRESS, over), { appointmentId: "appt", studioId: "studio", appOrigin: "https://hone.care", resultKind: "moved_and_reassigned", previousStartsAt: "2031-03-02T15:00:00Z" });
    const HONE_WORDING = "has been moved to";

    it("uses the published design, which names the new practitioner and the new time", async () => {
      publish("Published: ", "studio.name");
      expect(await send()).toBe("sent");
      expect(sent[0]!.text).toContain("Published: Synthetic Studio");
      expect(sent[0]!.text).toContain("with Synthetic Practitioner");
      expect(sent[0]!.text).toContain("Tuesday, March 4, 2031");
      expect(sent[0]!.text).not.toContain(HONE_WORDING);
    });

    it("keeps Hone's wording when the design hides the practitioner", async () => {
      publish("Published: ", "studio.name");
      const content = (snapshot.published as { content: { sections: Array<{ kind: string; details?: { practitioner: boolean } }> } }).content;
      content.sections.find((s) => s.kind === "hero")!.details!.practitioner = false;
      await send();
      expect(sent[0]!.text).not.toContain("Published:");
      expect(sent[0]!.text).toContain(`${HONE_WORDING} Tuesday, March 4, 2031`);
      expect(sent[0]!.text).toContain("with Synthetic Practitioner");
    });

    it("keeps Hone's wording when the practitioner has no name to show", async () => {
      publish("Published: ", "studio.name");
      await send({ practitioner: { display_name: null } });
      expect(sent[0]!.text).not.toContain("Published:");
      expect(sent[0]!.text).toContain("with your practitioner");
    });
  });

  it("the move action hands the notifier the time it moved the appointment from", () => {
    const source = readFileSync("app/(app)/calendar/move-appointment-actions.ts", "utf8");
    expect(source).toMatch(/notifyAppointmentMoved\(admin, \{[^}]*previousStartsAt: expectedStartsAt,[^}]*\}\)/);
  });

  it("keeps a booking-page-only address out of the moved email", async () => {
    publish("Address: ", "studio.address");
    await notifyAppointmentMoved(admin(ADDRESS, { studio: { address_visibility: "booking_page" } }), { appointmentId: "appt", studioId: "studio", appOrigin: "https://hone.care" });
    expect(selects.join(" ")).toMatch(/studio:studios\([^)]*\baddress_visibility\b[^)]*\)/);
    expect(sent[0]!.text).not.toContain("Synthetic Avenue");
  });
});
describe("notifyAppointmentMoved: a database without the address visibility setting", () => {
  beforeEach(() => {
    sent.length = 0;
    selects.length = 0;
    snapshot.published = null;
    missing.column = "address_visibility";
  });
  it("still sends the moved email, with the address", async () => {
    const status = await notifyAppointmentMoved(admin(ADDRESS), { appointmentId: "appt", studioId: "studio", appOrigin: "https://hone.care" });
    expect(status).toBe("sent");
    expect(sent[0]!.text).toContain(ADDRESS);
  });
});

