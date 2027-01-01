import { describe, expect, it } from "vitest";
import { checkOpening, remainingWindowDates, type OpeningIo } from "@/lib/waitlist/batch-send-check";
import type { ClaimedItem } from "@/lib/waitlist/over-invite-port";

const item = (o: Partial<ClaimedItem> = {}): ClaimedItem => ({
  itemId: "i1", batchId: "b", studioId: "s", entryId: "e1", actorUserId: "a", serviceId: "svc",
  startDate: "2026-12-14", endDate: "2026-12-20", allowedWeekdays: null, ttlHours: 48, ...o,
});
const slot = (d: string) => ({ start: `${d}T15:00:00Z`, end: `${d}T15:30:00Z` });

function io(o: { now?: string; tz?: string; slots?: Awaited<ReturnType<OpeningIo["slots"]>>; studio?: OpeningIo["studio"]; slotsFn?: OpeningIo["slots"] } = {}) {
  const asked: string[][] = [];
  const x: OpeningIo = {
    now: () => new Date(o.now ?? "2026-12-17T15:00:00Z"),
    studio: o.studio ?? (async () => ({ slug: "st", timezone: o.tz ?? "America/Toronto", bufferMinutes: 0 })),
    slots: o.slotsFn ?? (async ({ dates }) => (asked.push(dates), o.slots ?? { ok: true, slots: [slot(dates[0])], scanned: dates, skippedOutsideHorizon: [] })),
  };
  return { x, asked };
}

describe("remainingWindowDates", () => {
  it("starts at the later of the window start and the studio's today, and keeps only allowed weekdays", () => {
    expect(remainingWindowDates("2026-12-14", "2026-12-20", null, "2026-12-17")).toEqual(["2026-12-17", "2026-12-18", "2026-12-19", "2026-12-20"]);
    expect(remainingWindowDates("2026-12-21", "2026-12-22", null, "2026-12-17")).toEqual(["2026-12-21", "2026-12-22"]);
    expect(remainingWindowDates("2026-12-14", "2026-12-20", [1, 2], "2026-12-17")).toEqual([]);
    expect(remainingWindowDates("2026-12-14", "2026-12-16", null, "2026-12-17")).toEqual([]);
  });
});

describe("the send-time re-check of a batch item's opening", () => {
  it("a window that ended before the studio's today is expired, and no availability is read", async () => {
    const { x, asked } = io();
    expect(await checkOpening(item({ endDate: "2026-12-16" }), "background", x)).toBe("opening_expired");
    expect(asked).toEqual([]);
  });
  it("today is the studio's local date, not UTC: a window ending today in Toronto is still open at 02:00 UTC tomorrow", async () => {
    const { x } = io({ now: "2026-12-18T02:00:00Z" });
    expect(await checkOpening(item({ endDate: "2026-12-17" }), "background", x)).toBe("sendable");
    const { x: utc } = io({ now: "2026-12-18T02:00:00Z", tz: "UTC" });
    expect(await checkOpening(item({ endDate: "2026-12-17" }), "background", utc)).toBe("opening_expired");
  });
  it("a window whose remaining days include none of its weekdays is expired", async () => {
    const { x } = io();
    expect(await checkOpening(item({ allowedWeekdays: [1, 2] }), "background", x)).toBe("opening_expired");
  });
  it("in the background, a window with no bookable consultation left is filled; only the remaining days are read", async () => {
    const { x, asked } = io({ slots: { ok: true, slots: [], scanned: ["2026-12-17"], skippedOutsideHorizon: [] } });
    expect(await checkOpening(item(), "background", x)).toBe("opening_filled");
    expect(asked).toEqual([["2026-12-17", "2026-12-18", "2026-12-19", "2026-12-20"]]);
    const { x: closed } = io({ slots: { ok: false, kind: "no_open_days" } });
    expect(await checkOpening(item(), "background", closed)).toBe("opening_filled");
  });
  it("in the background, one bookable consultation left is enough to send", async () => {
    const { x } = io();
    expect(await checkOpening(item(), "background", x)).toBe("sendable");
  });
  it("days beyond the booking horizon cannot be judged yet, so they never make a window filled (all or some of its days)", async () => {
    const { x } = io({ slots: { ok: true, slots: [], scanned: [], skippedOutsideHorizon: ["2026-12-17"] } });
    expect(await checkOpening(item(), "background", x)).toBe("sendable");
    const { x: mixed } = io({ slots: { ok: true, slots: [], scanned: ["2026-12-17", "2026-12-18"], skippedOutsideHorizon: ["2026-12-19", "2026-12-20"] } });
    expect(await checkOpening(item(), "background", mixed)).toBe("sendable");
  });
  it("a studio without a public booking address still gets the expiry check, and is otherwise left to the admit command (never a loop)", async () => {
    const noSlug = (endDate: string) => checkOpening(item({ endDate }), "background", io({ studio: async () => ({ slug: null, timezone: "America/Toronto", bufferMinutes: 0 }), slotsFn: async () => { throw new Error("must not read slots"); } }).x);
    expect(await noSlug("2026-12-16")).toBe("opening_expired");
    expect(await noSlug("2026-12-20")).toBe("sendable");
  });
  it("a definitive 'cannot evaluate' (studio or service not bookable) is left to the admit command's own refusal, so the item never loops", async () => {
    const { x } = io({ slots: { ok: false, kind: "not_evaluable" } });
    expect(await checkOpening(item(), "background", x)).toBe("sendable");
  });
  it("the owner's confirm-time round is unchanged: its window starts on the studio's today, and a confirmed batch is sent even when the week looks full", async () => {
    let reads = 0;
    const { x } = io({ studio: async () => (reads++, null), slotsFn: async () => (reads++, { ok: true, slots: [], scanned: ["2026-12-17"], skippedOutsideHorizon: [] }) });
    expect(await checkOpening(item(), "scoped", x)).toBe("sendable");
    expect(reads).toBe(0);
  });
  it("any failed, malformed or hung read is read_failed, never sendable", async () => {
    expect(await checkOpening(item(), "background", io({ studio: async () => null }).x)).toBe("read_failed");
    expect(await checkOpening(item(), "background", io({ studio: async () => { throw new Error("x"); } }).x)).toBe("read_failed");
    expect(await checkOpening(item(), "background", io({ slots: { ok: false, kind: "unreadable" } }).x)).toBe("read_failed");
    expect(await checkOpening(item(), "background", io({ slotsFn: async () => { throw new Error("x"); } }).x)).toBe("read_failed");
    expect(await checkOpening(item({ endDate: "20261220" }), "background", io().x)).toBe("read_failed");
    const hung = io({ slotsFn: () => new Promise(() => {}) }).x;
    expect(await checkOpening(item(), "background", hung, 20)).toBe("read_failed");
  });
  it("an item whose studio can never be read still ends: once its window is over in every time zone it is expired without any read", async () => {
    const broken: OpeningIo["studio"][] = [async () => null, async () => ({ slug: "st", timezone: "Not/AZone", bufferMinutes: 0 }), () => new Promise(() => {})];
    for (const studio of broken) {
      const at = (now: string) => checkOpening(item({ endDate: "2026-12-16" }), "background", io({ now, studio }).x, 20);
      expect(await at("2026-12-17T11:59:00Z")).toBe("read_failed");
      expect(await at("2026-12-17T12:00:00Z")).toBe("opening_expired");
    }
  });
});
