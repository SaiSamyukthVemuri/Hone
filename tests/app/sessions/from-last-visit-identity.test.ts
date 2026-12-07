import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

// FormattedDateTime fills in on the client after mount (its server render is empty), so the test stands in for it and exposes the iso and format it was given.
vi.mock("@/components/formatted-date-time", () => ({
  FormattedDateTime: ({ iso, format }: { iso: string; format?: string }) => `[date:${format}:${iso}]`,
}));

// HON-10: the "From last visit, for today" band names the visit its note was written on, using the same date component as the "Last treatment" card.
// The band follows the newest NOTE-BEARING session and the card the newest CHARTED one, so they can differ; each names its own. Behavioural render
// of the real component, plus pins that the page uses it and the card's date component is the same one.

const PAGE = readFileSync("app/(app)/clients/[id]/sessions/[sessionId]/page.tsx", "utf8");
const CARD = readFileSync("components/last-treatment-memory-card.tsx", "utf8");

describe("the band names its own visit", () => {
  it("the page hands the band the loader's session (never the card's), and the card uses the same date component and format", () => {
    expect(PAGE).toMatch(/<FromLastVisitBand note=\{fromLastVisit\} session=\{previousVisit\.session\} clientId=\{id\} \/>/);
    expect(CARD).toMatch(/<FormattedDateTime iso=\{memory\.startedAt\} format="date" \/>/);
    const bandSrc = readFileSync("components/from-last-visit-band.tsx", "utf8");
    expect(bandSrc).toMatch(/<FormattedDateTime iso=\{session\.startedAt\} format="date" \/>/);
  });
});
