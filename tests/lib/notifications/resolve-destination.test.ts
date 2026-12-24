import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ followUps: vi.fn(), answers: true }));
vi.mock("@/lib/waitlist/followups-owner", () => ({ readFollowUps: h.followUps }));
vi.mock("@/lib/waitlist/decline-answers-gate", () => ({ waitlistDeclineAnswersEnabled: () => h.answers }));
vi.mock("@/lib/waitlist/decline-visibility-read", () => ({ loadEntryQueuePages: async () => new Map([[E, 2]]) }));
import { resolveDestination, type DestinationViewer } from "@/lib/notifications/resolve-destination";
import type { StoredNotification } from "@/lib/notifications/destination";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [STUDIO, OTHER, A, B, C, I, F, E] = [1, 2, 3, 4, 5, 6, 7, 8].map(id);
const viewer: DestinationViewer = { studioId: STUDIO, timezone: "America/New_York", userId: id(9), isOwner: true };
type Row = Record<string, unknown>;
let tables: Record<string, Row[]>;
let failing: boolean;

function db() {
  return {
    from(table: string) {
      let rows = tables[table] ?? [];
      const q = {
        select: () => q,
        eq: (k: string, v: unknown) => ((rows = rows.filter((r) => r[k] === v)), q),
        is: (k: string, v: unknown) => ((rows = rows.filter((r) => (r[k] ?? null) === v)), q),
        lte: (k: string, v: string) => ((rows = rows.filter((r) => typeof r[k] === "string" && Date.parse(r[k] as string) <= Date.parse(v))), q),
        order: (k: string) => ((rows = [...rows].sort((a, b) => String(b[k]).localeCompare(String(a[k])))), q),
        limit: (n: number) => ((rows = rows.slice(0, n)), q),
        maybeSingle: async () => (failing ? { data: null, error: { code: "57014" } } : { data: rows[0] ?? null, error: null }),
      };
      return q;
    },
  } as unknown as Parameters<typeof resolveDestination>[0];
}
const note = (event_type: string, over: Partial<StoredNotification> = {}): StoredNotification => ({ event_type, appointment_id: null, client_id: null, href: "/old", dedupe_key: null, created_at: "2026-12-24T10:00:00Z", ...over });
const open = (n: StoredNotification, as: Partial<DestinationViewer> = {}) => resolveDestination(db(), { ...viewer, ...as }, n);

beforeEach(() => {
  failing = false;
  h.answers = true;
  h.followUps.mockReset().mockResolvedValue({ kind: "ok", rows: [{ followupId: F, kind: "decline", invitationId: I, entryId: E, status: "open", eraseBy: null }] });
  tables = {
    appointments: [
      { id: A, studio_id: STUDIO, starts_at: "2027-01-02T03:00:00Z", rescheduled_to_appointment_id: B },
      { id: B, studio_id: STUDIO, starts_at: "2027-01-05T15:00:00Z", rescheduled_to_appointment_id: null },
    ],
    clients: [{ id: C, studio_id: STUDIO }],
    client_intake_forms: [
      { id: id(20), studio_id: STUDIO, client_id: C, submitted_at: "2026-01-01T00:00:00Z" },
      { id: id(21), studio_id: STUDIO, client_id: C, submitted_at: "2026-12-24T09:59:59Z" },
      { id: id(22), studio_id: STUDIO, client_id: C, submitted_at: "2026-12-25T00:00:00Z" },
    ],
    new_client_waitlist_entries: [{ id: E, studio_id: STUDIO, status: "waiting", joined_at: "2026-01-01T00:00:00Z" }],
  };
});

describe("the exact record", () => {
  it("opens the appointment with its day on the studio's own clock", async () => {
    expect(await open(note("new_booking", { appointment_id: A }))).toEqual({ kind: "open", href: `/calendar/${A}?view=day&day=2027-01-01` });
    expect(await open(note("appointment_cancelled", { appointment_id: A }))).toEqual({ kind: "open", href: `/calendar/${A}?view=day&day=2027-01-01` });
  });

  it("a reschedule follows the appointment to where it is now, and a circle ends", async () => {
    expect(await open(note("appointment_rescheduled", { appointment_id: A }))).toEqual({ kind: "open", href: `/calendar/${B}?view=day&day=2027-01-05` });
    tables.appointments[1].rescheduled_to_appointment_id = A;
    expect((await open(note("appointment_rescheduled", { appointment_id: A }))).kind).toBe("open");
  });

  it("opens the submitted intake: by its id, or for an old row the last one submitted by then", async () => {
    const old = note("intake_submitted", { client_id: C });
    expect(await open({ ...old, href: `/clients/${C}/intake?intake=${id(20)}` })).toEqual({ kind: "open", href: `/clients/${C}/intake?intake=${id(20)}` });
    expect(await open(old)).toEqual({ kind: "open", href: `/clients/${C}/intake?intake=${id(21)}` });
    tables.client_intake_forms = [];
    expect(await open(old)).toEqual({ kind: "open", href: `/clients/${C}/intake` });
    expect(await open({ ...old, href: `/clients/${C}/intake?intake=${id(20)}` })).toEqual({ kind: "gone" });
  });

  it("opens the card on the client's Billing tab, for an owner only", async () => {
    for (const type of ["card_added", "card_replaced"]) {
      expect(await open(note(type, { client_id: C }))).toEqual({ kind: "open", href: `/clients/${C}?tab=billing` });
      expect(await open(note(type, { client_id: C }), { isOwner: false })).toEqual({ kind: "gone" });
    }
  });

  it("opens the person's waitlist reply, or their entry while replies are switched off", async () => {
    const declined = note("waitlist_offer_declined", { dedupe_key: `waitlist-decline:${I}` });
    expect(await open(declined)).toEqual({ kind: "open", href: `/waitlist?followup=1#follow-up-${F}` });
    expect(h.followUps).toHaveBeenCalledWith(STUDIO, viewer.userId, I);
    expect(await open(note("waitlist_withdrawal_requested", { dedupe_key: `waitlist-withdrawal:${F}` }))).toEqual({ kind: "open", href: `/waitlist?followup=1#follow-up-${F}` });
    h.answers = false;
    expect(await open(declined)).toEqual({ kind: "open", href: `/waitlist?section=waiting&page=2#entry-${E}` });
    h.followUps.mockClear();
    expect(await open(declined, { isOwner: false })).toEqual({ kind: "gone" });
    expect(h.followUps, "a practitioner starts no owner read").not.toHaveBeenCalled();
  });
});

describe("a waitlist reply the page no longer lists", () => {
  const declined = note("waitlist_offer_declined", { dedupe_key: `waitlist-decline:${I}` });
  const reply = (status: string, eraseBy: string | null) => h.followUps.mockResolvedValue({ kind: "ok", rows: [{ followupId: F, kind: "decline", invitationId: I, entryId: E, status, eraseBy }] });

  it("a closed reply still opens while its answers are kept", async () => {
    reply("handled", "2027-03-01T00:00:00Z");
    expect(await open(declined)).toEqual({ kind: "open", href: `/waitlist?followup=1#follow-up-${F}` });
  });

  it("a closed reply without answers opens the person's entry, or says it is gone", async () => {
    reply("kept", null);
    expect(await open(declined)).toEqual({ kind: "open", href: `/waitlist?section=waiting&page=2#entry-${E}` });
    tables.new_client_waitlist_entries = [];
    expect(await open(declined)).toEqual({ kind: "gone" });
  });
});

describe("a record that cannot be opened", () => {
  it.each([
    note("new_booking", { appointment_id: A }),
    note("appointment_rescheduled", { appointment_id: A }),
    note("intake_submitted", { client_id: C }),
    note("card_added", { client_id: C }),
    note("later", { client_id: C }),
  ])("$event_type: deleted and in another studio look the same", async (n) => {
    const inOtherStudio = await open(n, { studioId: OTHER });
    tables = {};
    expect(inOtherStudio).toEqual({ kind: "gone" });
    expect(await open(n)).toEqual(inOtherStudio);
  });

  it("a failed read is not called deleted", async () => {
    failing = true;
    expect(await open(note("new_booking", { appointment_id: A }))).toEqual({ kind: "failed" });
    h.followUps.mockResolvedValue({ kind: "unknown" });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await open(note("waitlist_offer_declined", { dedupe_key: `waitlist-decline:${I}` }))).toEqual({ kind: "failed" });
    expect(warn.mock.calls).toEqual([["[notification-destination]", { event: "notification_waitlist_read_failed" }]]);
    warn.mockRestore();
  });
});
