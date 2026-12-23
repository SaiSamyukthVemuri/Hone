import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
vi.mock("@/components/formatted-date-time", () => ({
  FormattedDateTime: ({ iso, format }: { iso: string; format?: string }) => `[date:${format}:${iso}]`,
}));
const PAGE = readFileSync("app/(app)/clients/[id]/sessions/[sessionId]/page.tsx", "utf8");
const CARD = readFileSync("components/last-treatment-memory-card.tsx", "utf8");
describe("the band names its own visit", () => {
  it("the page hands the band the loader's session (never the card's), and the card uses the same date component and format", () => {
    expect(PAGE).toMatch(/<LastVisitBox note=\{fromLastVisit\} session=\{previousVisit\.session\} clientId=\{id\} details=\{lastVisitDetails\} unavailable=\{previousVisit\.unavailable\} \/>/);
    const boxSrc = readFileSync("app/(app)/clients/[id]/sessions/[sessionId]/LastVisitBox.tsx", "utf8");
    expect(boxSrc).toMatch(/<FromLastVisitBand note=\{note\} session=\{session\} clientId=\{clientId\} \/>/);
    expect(boxSrc).toMatch(/<FormattedDateTime iso=\{session\.startedAt\} format="date" \/>/);
    expect(CARD).toMatch(/<FormattedDateTime iso=\{memory\.startedAt\} format="date" \/>/);
    const bandSrc = readFileSync("components/from-last-visit-band.tsx", "utf8");
    expect(bandSrc).toMatch(/<FormattedDateTime iso=\{session\.startedAt\} format="date" \/>/);
  });
});
