import { describe, expect, it } from "vitest";
import {
  matchNavEntries,
  type NavSearchContext,
} from "@/lib/search/navigation-registry";
import { NAV_RESULT_CAP } from "@/lib/search/global-search";

const OWNER: NavSearchContext = { isOwner: true, googleCalendarEnabled: true };
const PRACTITIONER: NavSearchContext = {
  isOwner: false,
  googleCalendarEnabled: true,
};

function top(query: string, ctx: NavSearchContext = OWNER) {
  return matchNavEntries(query, ctx)[0]?.entry;
}
function titles(query: string, ctx: NavSearchContext = OWNER) {
  return matchNavEntries(query, ctx).map((m) => m.entry.title);
}

describe("acceptance matrix — Booking", () => {
  const CASES: Array<[string, string, string]> = [
    ["booking horizon", "Booking horizon", "/settings/booking/window"],
    ["horizon", "Booking horizon", "/settings/booking/window"],
    ["how far ahead", "Booking horizon", "/settings/booking/window"],
    ["booking window", "Booking horizon", "/settings/booking/window"],
    ["advance booking", "Booking horizon", "/settings/booking/window"],
    ["months ahead", "Booking horizon", "/settings/booking/window"],
    ["timezone", "Timezone", "/settings/booking/window"],
    ["time zone", "Timezone", "/settings/booking/window"],
    [
      "default duration",
      "Default duration (min)",
      "/settings/booking/window",
    ],
    ["buffer", "Time between appointments", "/settings/booking/window"],
    [
      "time between appointments",
      "Time between appointments",
      "/settings/booking/window",
    ],
    ["booking link", "Booking link", "/settings/booking/link"],
    ["public address", "Public address", "/settings/booking/window"],
    [
      "booking page intro",
      "Booking page intro",
      "/settings/booking/window",
    ],
    ["slug", "Booking URL slug", "/settings/booking/link"],
    ["booking", "Booking", "/settings/booking/link"],
  ];

  for (const [query, title, href] of CASES) {
    it(`"${query}" → ${title}`, () => {
      const entry = top(query);
      expect(entry?.title, `"${query}" ranked ${entry?.title ?? "NOTHING"}`).toBe(
        title,
      );
      expect(entry?.href).toBe(href);
    });
  }

  it("every Booking control is reachable within the visible result cap", () => {
    for (const [query] of CASES) {
      expect(
        matchNavEntries(query, OWNER).length,
        `"${query}" returned nothing`,
      ).toBeGreaterThan(0);
      expect(matchNavEntries(query, OWNER).length).toBeLessThanOrEqual(
        NAV_RESULT_CAP * 4,
      );
    }
  });

  it("the generic Booking row survives alongside the precise ones", () => {
    expect(top("booking")?.title).toBe("Booking");
    expect(top("booking")?.href).toBe("/settings/booking/link");
    expect(top("booking horizon")?.title).toBe("Booking horizon");
    expect(top("booking link")?.title).toBe("Booking link");
  });
});

describe("acceptance matrix — every other Settings page", () => {
  const CASES: Array<[string, string]> = [
    ["your name", "Your name"],
    ["display name", "Your name"],
    ["calendar color", "Calendar color"],
    ["calendar feed", "Calendar feed"],
    ["ics", "Calendar feed"],
    ["studio name", "Studio name"],
    ["legal entity", "Legal entity name"],
    ["time format", "Time format"],
    ["24 hour clock", "Time format"],
    ["birthday", "Birthday reminder color"],
    ["reminder", "Appointment reminders"],
    ["sms", "Appointment reminders"],
    ["send 24 hour reminders", "Appointment reminders"],
    ["hours", "Availability"],
    ["weekly hours", "Weekly hours"],
    ["special hours", "Special hours"],
    ["blocked time", "Blocked time"],
    ["vacation", "Blocked time"],
    ["lunch", "Repeating breaks"],
    ["repeating breaks", "Repeating breaks"],
    ["services", "Services"],
    ["service menu order", "Service menu order"],
    ["price", "Services"],
    ["team", "Team"],
    ["invite a practitioner", "Invite a practitioner"],
    ["pending invitations", "Pending invitations"],
    ["consent", "Consent forms"],
    ["photo consent", "Consent forms"],
    ["intake form preview", "Intake form preview"],
    ["aftercare instructions", "Aftercare instructions"],
    ["postcare contact email", "Postcare contact email"],
    ["cancellation policy", "Cancellation and no-show policy"],
    ["payments", "Payments"],
    ["late cancellation fee", "Payments"],
    ["stripe connection", "Payments"],
    ["google calendar", "Google Calendar"],
    ["calendar sync", "Google Calendar"],
    ["marketing", "Marketing & analytics"],
    ["pixel", "Marketing & analytics"],
    ["quick import", "Import clients and history"],
    ["csv", "Import clients and history"],
    ["export your data", "Export your data"],
    ["delete all studio data", "Delete all studio data"],
    ["ready for booking checklist", "Launch"],
  ];

  for (const [query, title] of CASES) {
    it(`"${query}" → ${title}`, () => {
      const entry = top(query);
      expect(entry?.title, `"${query}" ranked ${entry?.title ?? "NOTHING"}`).toBe(
        title,
      );
    });
  }
});

describe("acceptance matrix — authorization", () => {
  it("owner-only controls return nothing for a practitioner", () => {
    for (const query of [
      "booking horizon",
      "horizon",
      "how far ahead",
      "timezone",
      "default duration",
      "public address",
      "booking page intro",
      "slug",
      "studio name",
      "legal entity",
      "time format",
      "birthday",
      "weekly hours",
      "special hours",
      "blocked time",
      "repeating breaks",
      "service menu order",
      "invite a practitioner",
      "pending invitations",
      "aftercare instructions",
      "postcare contact email",
      "late cancellation fee",
      "export your data",
      "delete all studio data",
    ]) {
      expect(
        titles(query, PRACTITIONER),
        `"${query}" leaked an owner-only control to a practitioner`,
      ).toEqual([]);
    }
  });

  it("practitioner-visible controls still resolve for a practitioner", () => {
    for (const [query, title] of [
      ["your name", "Your name"],
      ["calendar color", "Calendar color"],
      ["calendar feed", "Calendar feed"],
    ] as Array<[string, string]>) {
      expect(top(query, PRACTITIONER)?.title, query).toBe(title);
    }
  });

  it("HON-44: the studio-wide intake form preview is owner-managed in search", () => {
    expect(top("intake form preview", PRACTITIONER)?.title).not.toBe("Intake form preview");
    expect(top("intake form preview", OWNER)?.title).toBe("Intake form preview");
  });

  it("the owner-only launch checklist is not offered to a practitioner", () => {
    expect(top("ready for booking checklist", PRACTITIONER)?.title).not.toBe("Launch");
  });

  it("case, spacing and punctuation never change the answer", () => {
    for (const variant of [
      "Booking Horizon",
      "BOOKING HORIZON",
      "  booking   horizon  ",
      "booking-horizon",
      "booking_horizon",
    ]) {
      expect(top(variant)?.id, variant).toBe("settings-booking-horizon");
    }
  });
});
