import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import Archived from "@/app/(app)/settings/waitlist/archived/page";
import Released from "@/app/(app)/settings/waitlist/released/page";
import Search from "@/app/(app)/settings/waitlist/search/page";

const { who, history } = vi.hoisted(() => ({ who: vi.fn(), history: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({ requirePractitionerWithStudio: who }));
vi.mock("@/lib/waitlist/invitation-history-server", () => ({ loadInvitationHistory: history }));
vi.mock("@/lib/waitlist/reply-contact", () => ({ loadReplyContacts: async () => ({ kind: "unknown" }) }));
vi.mock("@/lib/waitlist/entry-search", async (orig) => {
  const entries = [{ id: "one", name: "Alex A" }, { id: "two", name: "Alex B" }];
  const hits = async () => ({ kind: "ok", hits: entries });
  return {
    ...(await orig<typeof import("@/lib/waitlist/entry-search")>()),
    listArchivedEntries: async () => ({ kind: "ok", entries }),
    listReleasedEntries: hits,
    searchWaitlistEntries: hits,
  };
});

afterEach(() => {
  vi.restoreAllMocks();
});

it.each([
  ["Released", Released],
  ["Archived", Archived],
  ["Search", () => Search({ searchParams: Promise.resolve({ q: "Alex" }) })],
] as const)("%s shares one invitation formatter across entries only within the current render", async (_, page) => {
  const DateTimeFormat = Intl.DateTimeFormat;
  const formatters = vi.spyOn(Intl, "DateTimeFormat").mockImplementation(function (...args: ConstructorParameters<typeof DateTimeFormat>) {
    return new DateTimeFormat(...args);
  });
  const render = async (timezone: string) => {
    who.mockResolvedValue({ practitioner: { role: "owner" }, studio: { id: "studio", timezone } });
    return renderToStaticMarkup(await page());
  };
  history.mockResolvedValue({ kind: "unknown" });
  expect(await render("UTC")).toContain("Invitation history is unavailable");
  expect(formatters).not.toHaveBeenCalled();

  const invitation = { issuedAt: "2026-03-08T06:59:00Z", expiresAt: "2026-03-08T07:01:00Z" };
  const byEntry = new Map([
    ["one", [{ ...invitation, invitationId: "i1" }]],
    ["two", [{ ...invitation, invitationId: "i2" }]],
  ]);
  history.mockResolvedValue({ kind: "ok", byEntry });
  const toronto = await render("America/Toronto");
  expect(toronto.match(/1:59 AM/g)).toHaveLength(2);
  expect(toronto.match(/3:01 AM/g)).toHaveLength(2);
  expect(formatters).toHaveBeenCalledTimes(1);

  expect((await render("UTC")).match(/7:01 AM/g)).toHaveLength(2);
  expect(formatters).toHaveBeenCalledTimes(2);
  expect((await render("UTC")).match(/7:01 AM/g)).toHaveLength(2);
  expect(formatters).toHaveBeenCalledTimes(3);
});
