import { describe, expect, it } from "vitest";
import {
  clientPreheader,
  preheaderBlock,
  studioPreheader,
  withPreheader,
} from "@/lib/email/preheader";
import {
  buildCancellationEmail,
  buildClientConfirmationEmail,
  buildPractitionerNotificationEmail,
} from "@/lib/email/templates/appointment";
import {
  build24hReminderEmail,
  build2hReminderEmail,
  buildNoShowFollowupEmail,
} from "@/lib/email/templates/reminders";
import { buildPostcareEmail } from "@/lib/email/templates/postcare";
import { buildPortalMessageNotificationEmail } from "@/lib/email/templates/portal-message-notification";
import { buildPortalReplyNotificationEmail } from "@/lib/email/templates/portal-reply-notification";
import { buildPortalMagicLinkEmail } from "@/lib/email/templates/portal-magic-link";
import { buildIntakeRequestEmail } from "@/lib/email/templates/intake-request";
import { buildIntakeReminderEmail } from "@/lib/email/templates/intake-reminder";
import {
  FORBIDDEN,
  PREVIEW_CHARS,
  plainTextPreview,
  previewLeaks,
  previewWindow,
  simulatedPreview,
} from "./helpers/email-preview";

const CLIENT = "Zephyrine Synthetic-Client";
const SERVICE = "Synthetic Upper Lip Electrolysis";
const SHORTEST_STUDIO = "Q";
const DEFAULT_STUDIO = "Synthetic Studio";
const LONG_STUDIO = "Synthetic Studio of the Northern Riverside Wellness Collective";
const STUDIO_NAMES = [SHORTEST_STUDIO, DEFAULT_STUDIO, LONG_STUDIO];
const TZ = "America/Toronto";
const START = new Date("2031-03-04T20:45:00Z");
const END = new Date("2031-03-04T21:30:00Z");

type Case = [
  label: string,
  build: () => { subject: string; html: string; text: string },
  expected: string,
];

function casesFor(STUDIO: string): Case[] {
  const reminderProps = {
    clientName: CLIENT,
    studioName: STUDIO,
    studioAddress: null,
    practitionerName: "Synthetic Practitioner",
    serviceName: SERVICE,
    durationMinutes: 45,
    startsAt: START,
    endsAt: END,
    timezone: TZ,
    cancellationUrl: "https://hone.care/cancel/tok_SYNTH",
    rescheduleUrl: null,
    preCareInstructions: null,
    treatmentTimeLine: null,
    bookingReference: "K3M9QX",
  };
  return [
  [
    "client confirmation",
    () =>
      buildClientConfirmationEmail({
        ...reminderProps,
        studioEmail: "studio@synthetic.invalid",
        intakeUrl: null,
        bookingReference: "K3M9QX",
      }),
    clientPreheader(STUDIO),
  ],
  [
    "practitioner new-booking notification",
    () =>
      buildPractitionerNotificationEmail({
        practitionerName: "Synthetic Practitioner",
        clientName: CLIENT,
        clientEmail: "client@synthetic.invalid",
        clientPhone: null,
        studioName: STUDIO,
        serviceName: SERVICE,
        startsAt: START,
        endsAt: END,
        timezone: TZ,
        notes: null,
        appointmentUrl: "https://hone.care/calendar/x",
        referralSourceLabel: null,
        bookingReference: "K3M9QX",
      }),
    studioPreheader(STUDIO),
  ],
  [
    "cancellation, client-facing",
    () =>
      buildCancellationEmail({
        bookingReference: "K3M9QX",
        recipientName: CLIENT,
        clientName: CLIENT,
        studioName: STUDIO,
        serviceName: SERVICE,
        durationMinutes: 45,
        startsAt: START,
        timezone: TZ,
        actorName: null,
        actorRole: "practitioner",
        reason: null,
        isClient: true,
      }),
    clientPreheader(STUDIO),
  ],
  [
    "cancellation, studio-facing",
    () =>
      buildCancellationEmail({
        bookingReference: "K3M9QX",
        recipientName: "Synthetic Practitioner",
        clientName: CLIENT,
        studioName: STUDIO,
        serviceName: SERVICE,
        durationMinutes: 45,
        startsAt: START,
        timezone: TZ,
        actorName: CLIENT,
        actorRole: "client",
        reason: null,
        isClient: false,
      }),
    studioPreheader(STUDIO),
  ],
  ["24h reminder", () => build24hReminderEmail(reminderProps), clientPreheader(STUDIO)],
  ["2h reminder", () => build2hReminderEmail(reminderProps), clientPreheader(STUDIO)],
  [
    "no-show follow-up",
    () => buildNoShowFollowupEmail({ bookingReference: "K3M9QX", clientName: CLIENT, studioName: STUDIO, rebookUrl: null }),
    clientPreheader(STUDIO),
  ],
  [
    "postcare",
    () =>
      buildPostcareEmail({
        bookingReference: "K3M9QX",
        clientName: CLIENT,
        studioName: STUDIO,
        studioEmail: null,
        practitionerName: null,
        serviceName: SERVICE,
        startsAt: START,
        timezone: TZ,
        aftercareText: "Synthetic aftercare text.",
        warningSignsText: null,
        productRecommendationsText: null,
        reviewUrl: null,
      }),
    clientPreheader(STUDIO),
  ],
  [
    "portal message notification",
    () =>
      buildPortalMessageNotificationEmail({
        studioName: STUDIO,
        portalLoginUrl: "https://hone.care/portal/login?studio=synthetic",
      }),
    clientPreheader(STUDIO),
  ],
  [
    "portal reply notification (studio-facing)",
    () =>
      buildPortalReplyNotificationEmail({
        studioName: STUDIO,
        clientProfileUrl: "https://hone.care/clients/x",
      }),
    studioPreheader(STUDIO),
  ],
  [
    "portal magic link",
    () =>
      buildPortalMagicLinkEmail({
        studioName: STUDIO,
        magicLink: "https://hone.care/portal/verify/tok_SYNTH",
      }),
    clientPreheader(STUDIO),
  ],
  [
    "intake request (no studio name, per the intake rule)",
    () =>
      buildIntakeRequestEmail({
        intakeReference: "K3M9QX",
        studioName: STUDIO,
        intakeUrl: "https://hone.care/intake/tok_SYNTH",
      }),
    clientPreheader(null),
  ],
  [
    "intake reminder (no studio name, per the intake rule)",
    () =>
      buildIntakeReminderEmail({
        bookingReference: "K3M9QX",
        kind: "24h",
        studioName: STUDIO,
        intakeUrl: "https://hone.care/intake/tok_SYNTH",
        startsAt: START,
        timezone: TZ,
      }),
    clientPreheader(null),
  ],
  ];
}

function afterPreheader(preview: string, preheader: string): string | null {
  if (preheader.startsWith(preview)) return "";
  if (preview.startsWith(preheader)) return preview.slice(preheader.length);
  return null;
}

describe.each(STUDIO_NAMES)("every preheader-bearing template, studio %j: the preview is the neutral preheader only", (studioName) => {
  it.each(casesFor(studioName))("%s", (_label, build, expected) => {
    const { html, subject } = build();
    const afterBody = html.slice(html.search(/<body\b[^>]*>/i)).replace(/^<body\b[^>]*>/i, "");
    expect(afterBody.startsWith("<div data-hone-preheader")).toBe(true);
    expect(html.match(/data-hone-preheader/g)).toHaveLength(1);
    const normalized = simulatedPreview(html);
    const rest = afterPreheader(normalized, expected);
    expect(rest, `preview does not open with the preheader: ${normalized}`).not.toBeNull();
    expect(previewLeaks(subject, rest ?? ""), `filler-stripping preview of ${_label}: ${normalized}`).toEqual([]);
    const window = previewWindow(html);
    const windowRest = afterPreheader(window, expected);
    expect(windowRest).not.toBeNull();
    expect(windowRest ?? "").toMatch(/^[\u2007\ufeff\u034f\s]*$/);
    for (const re of FORBIDDEN) expect(expected).not.toMatch(re);
  });
});

describe.each(STUDIO_NAMES)("every preheader-bearing template, studio %j: a plain-text client's preview leaks nothing", (studioName) => {
  it.each(casesFor(studioName))("%s", (_label, build) => {
    const { text, subject } = build();
    const preview = plainTextPreview(text);
    expect(previewLeaks(subject, preview), `text-part preview of ${_label}: ${preview}`).toEqual([]);
  });
});

describe("helper", () => {
  it("escapes the preheader text", () => {
    expect(preheaderBlock(`A <b>"x"</b> & y`)).toContain("A &lt;b&gt;&quot;x&quot;&lt;/b&gt; &amp; y");
  });
  it("inserts right after <body>, or first when there is no body tag", () => {
    expect(withPreheader('<html><body class="a"><p>x</p></body></html>', "P")).toMatch(
      /^<html><body class="a"><div data-hone-preheader[^>]*>P<\/div>/,
    );
    expect(withPreheader("<p>x</p>", "P").startsWith("<div data-hone-preheader")).toBe(true);
  });
  it("the neutral copy names only the studio", () => {
    expect(clientPreheader(DEFAULT_STUDIO).startsWith(`A message from ${DEFAULT_STUDIO}. Open it to see the details.`)).toBe(true);
    expect(clientPreheader("  ").startsWith("Open this message to see the details.")).toBe(true);
    expect(studioPreheader(null).startsWith("New activity in Hone. Open it to see the details.")).toBe(true);
  });
  it("fills the whole preview window whatever the studio name's length (Codex P1 4355048631)", () => {
    for (const name of [SHORTEST_STUDIO, DEFAULT_STUDIO, LONG_STUDIO, null, "  "]) {
      for (const p of [clientPreheader(name), studioPreheader(name)]) {
        expect(p.length, JSON.stringify(p)).toBeGreaterThanOrEqual(PREVIEW_CHARS + 16);
        for (const re of FORBIDDEN) expect(p).not.toMatch(re);
      }
    }
  });
});
