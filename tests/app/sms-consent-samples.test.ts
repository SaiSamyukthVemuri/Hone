import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
vi.mock("server-only", () => ({}));
vi.mock("next/font/local", () => ({ default: () => ({ className: "", variable: "", style: {} }) }));
import SmsConsentPage from "@/app/sms-consent/page";
import {
  build24hReminderSms,
  build2hReminderSms,
  buildBookingConfirmationSms,
  buildWaitlistInvitationSms,
} from "@/lib/sms/templates";

const STUDIO = "Example Studio";
const START = new Date("2030-06-04T18:30:00Z");
const TZ = "America/Toronto";
const LINK = "https://hone.care/example";

const decode = (html: string) =>
  html.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">");

// The page says it shows exactly what is sent. Texts carry long links until 0448 is applied, and keep
// them whenever issuing a short link fails, so the long-link form must stay on the page.
describe("/sms-consent samples stay true before and after short links", () => {
  const html = decode(renderToStaticMarkup(SmsConsentPage()));

  it("shows today's long-link text for every appointment and waitlist sample", () => {
    const today = [
      buildBookingConfirmationSms({ studioName: STUDIO, startsAt: START, timezone: TZ, intakeUrl: null, manageUrl: LINK }),
      build24hReminderSms({ studioName: STUDIO, startsAt: START, timezone: TZ, manageUrl: LINK }),
      build2hReminderSms({ studioName: STUDIO, startsAt: START, timezone: TZ, manageUrl: LINK }),
      buildWaitlistInvitationSms({
        studioName: STUDIO,
        invitationUrl: "https://hone.care/invitation/example",
        expiresAtLabel: "Friday, June 7 at 5:00 PM",
      }),
    ];
    for (const body of today) expect(html).toContain(body);
  });

  it("shows the short-link form beside it, labelled as the form used once short links are on", () => {
    expect(html.match(/https:\/\/hone\.care\/i\/Example0Link1Sample2xy/g)?.length).toBe(4);
    const labelled = html.match(/Today:.*?https:\/\/hone\.care\/(?!i\/).*?Once short links are on:.*?https:\/\/hone\.care\/i\//gs);
    expect(labelled?.length).toBe(4);
  });
});
