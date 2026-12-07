import { describe, it, expect, vi, beforeEach } from "vitest";

// A staff email links to one record: "Open in Hone" on a new booking opens /calendar/<id>, and a portal reply opens
// /clients/<id>. The link names no studio. An owner of two studios who was working in the other one got a 404 for a real
// booking. The page now offers a switch to the studio that holds the record, and the switch re-checks everything.

const STUDIO_A = "aaaaaaaa-0000-4000-8000-000000000001";
const STUDIO_B = "bbbbbbbb-0000-4000-8000-000000000002";
const STUDIO_C = "cccccccc-0000-4000-8000-000000000003";
const APPT = "0e0e0e0e-1111-4111-8111-111111111111";
const CLIENT = "0c0c0c0c-2222-4222-8222-222222222222";

const mocks = vi.hoisted(() => ({
  redirect: vi.fn(),
  setSelected: vi.fn(),
  memberships: [] as Array<{ studioId: string; studioName: string; role: string }>,
  // Which studio holds each record id, as the RLS-scoped database would answer.
  rows: new Map<string, string>(),
  reads: [] as Array<{ table: string; id?: string; studioEq?: string; studioIn?: string[] }>,
  selected: null as string | null,
}));

vi.mock("next/navigation", () => ({
  redirect: (to: string) => { mocks.redirect(to); throw new Error(`REDIRECT:${to}`); },
  notFound: () => { throw new Error("NOT_FOUND"); },
  useRouter: () => ({ push: () => undefined, refresh: () => undefined }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/supabase/selected-studio", () => ({
  setSelectedStudioId: async (id: string) => { mocks.setSelected(id); },
  readSelectedStudioId: async () => mocks.selected,
}));

function fakeSupabase() {
  return {
    from(table: string) {
      const read: { table: string; id?: string; studioEq?: string; studioIn?: string[] } = { table };
      mocks.reads.push(read);
      const answer = () => {
        const holder = read.id ? mocks.rows.get(read.id) : undefined;
        const visible = holder !== undefined && (read.studioEq ? holder === read.studioEq : true) && (read.studioIn ? read.studioIn.includes(holder) : true);
        return { data: visible ? { id: read.id, studio_id: holder, client: null } : null, error: null };
      };
      const chain = {
        select: () => chain,
        eq: (col: string, v: string) => { if (col === "id") read.id = v; if (col === "studio_id") read.studioEq = v; return chain; },
        in: (col: string, v: string[]) => { if (col === "studio_id") read.studioIn = v; return chain; },
        maybeSingle: async () => answer(),
      };
      return chain;
    },
  };
}

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => fakeSupabase() }));
vi.mock("@/lib/supabase/queries", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  requirePractitionerWithStudio: async () => ({ practitioner: { id: "p", role: "owner", user_id: "u" }, studio: { id: STUDIO_A, name: "Studio A", timezone: "UTC" } }),
  listActiveStudioMemberships: async () => mocks.memberships,
  getCurrentPractitionerWithStudio: async () => ({ practitioner: { id: "p", role: "owner" }, studio: { id: STUDIO_A } }),
  getClientById: async () => null,
}));

const { recordPath, findRecordInOtherStudio } = await import("@/lib/studio/record-in-other-studio");
const { openRecordInStudioAction } = await import("@/app/(app)/open-record-in-studio-action");
const { OtherStudioRecordNotice } = await import("@/components/other-studio-record-notice");
// The page modules are large; importing them once here keeps that cost out of each test's timeout.
const CalendarPage = (await import("@/app/(app)/calendar/[id]/page")).default;
const ClientPage = (await import("@/app/(app)/clients/[id]/page")).default;

const TWO_STUDIOS = [
  { studioId: STUDIO_A, studioName: "Studio A", role: "owner" },
  { studioId: STUDIO_B, studioName: "Studio B", role: "owner" },
];

beforeEach(() => {
  mocks.redirect.mockClear();
  mocks.setSelected.mockClear();
  mocks.memberships = TWO_STUDIOS;
  mocks.rows = new Map();
  mocks.reads = [];
  mocks.selected = STUDIO_A;
});

function form(fields: Record<string, string>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
}

describe("recordPath", () => {
  it("builds only a fixed prefix plus a strict UUID", () => {
    expect(recordPath("appointment", APPT)).toBe(`/calendar/${APPT}`);
    expect(recordPath("client", CLIENT.toUpperCase())).toBe(`/clients/${CLIENT}`);
    for (const bad of ["", "../settings", `${APPT}/edit`, `${APPT}?x=1`, "//evil.example", APPT.slice(1)]) {
      expect(recordPath("appointment", bad)).toBeNull();
    }
    expect(recordPath("settings", APPT)).toBeNull();
    expect(recordPath("appointment", null)).toBeNull();
  });
});

describe("findRecordInOtherStudio", () => {
  it("names the other active studio that holds the record and reads only the viewer's other studios", async () => {
    mocks.rows.set(APPT, STUDIO_B);
    const found = await findRecordInOtherStudio(fakeSupabase() as never, { kind: "appointment", id: APPT, currentStudioId: STUDIO_A, memberships: TWO_STUDIOS });
    expect(found).toEqual(TWO_STUDIOS[1]);
    expect(mocks.reads.at(-1)).toMatchObject({ table: "appointments", id: APPT, studioIn: [STUDIO_B] });
  });

  it("is null for a record in a studio the viewer is not a member of, and for a single-studio viewer", async () => {
    mocks.rows.set(APPT, STUDIO_C);
    expect(await findRecordInOtherStudio(fakeSupabase() as never, { kind: "appointment", id: APPT, currentStudioId: STUDIO_A, memberships: TWO_STUDIOS })).toBeNull();
    mocks.rows.set(APPT, STUDIO_B);
    mocks.reads = [];
    expect(await findRecordInOtherStudio(fakeSupabase() as never, { kind: "appointment", id: APPT, currentStudioId: STUDIO_A, memberships: [TWO_STUDIOS[0]] })).toBeNull();
    expect(mocks.reads).toEqual([]);
  });
});

describe("calendar appointment page, opened from a staff email", () => {
  const open = () => CalendarPage({ params: Promise.resolve({ id: APPT }), searchParams: Promise.resolve({}) });

  it("offers a switch when the booking is in the owner's other studio, instead of a 404", async () => {
    mocks.rows.set(APPT, STUDIO_B);
    const el = (await open()) as { type: unknown; props: Record<string, unknown> };
    expect(el.type).toBe(OtherStudioRecordNotice);
    expect(el.props).toEqual({ kind: "appointment", recordId: APPT, studioId: STUDIO_B, studioName: "Studio B" });
  });

  it("with no studio selection (one membership) it is a 404 decided without any further read", async () => {
    mocks.rows.set(APPT, STUDIO_B);
    mocks.selected = null;
    await expect(open()).rejects.toThrow("NOT_FOUND");
    expect(mocks.reads.filter((r) => r.studioIn)).toEqual([]);
  });

  it("is still a 404 for a booking in a studio the viewer does not belong to", async () => {
    mocks.rows.set(APPT, STUDIO_C);
    await expect(open()).rejects.toThrow("NOT_FOUND");
  });
});

describe("client profile page, opened from a portal-reply email", () => {
  it("offers a switch when the client is in the owner's other studio, and is a 404 otherwise", async () => {
    const open = () => ClientPage({ params: Promise.resolve({ id: CLIENT }), searchParams: Promise.resolve({}) });
    mocks.rows.set(CLIENT, STUDIO_B);
    const el = (await open()) as { type: unknown; props: Record<string, unknown> };
    expect(el.type).toBe(OtherStudioRecordNotice);
    expect(el.props).toEqual({ kind: "client", recordId: CLIENT, studioId: STUDIO_B, studioName: "Studio B" });
    mocks.rows.set(CLIENT, STUDIO_C);
    await expect(open()).rejects.toThrow("NOT_FOUND");
  });
});

describe("openRecordInStudioAction", () => {
  it("selects the record's studio and opens the record", async () => {
    mocks.rows.set(APPT, STUDIO_B);
    await expect(openRecordInStudioAction(form({ kind: "appointment", record_id: APPT, studio_id: STUDIO_B }))).rejects.toThrow(`REDIRECT:/calendar/${APPT}`);
    expect(mocks.setSelected).toHaveBeenCalledWith(STUDIO_B);
  });

  it("refuses a studio the viewer is not a member of, a record outside that studio, and a malformed id, changing nothing", async () => {
    mocks.rows.set(APPT, STUDIO_C);
    const cases = [
      { kind: "appointment", record_id: APPT, studio_id: STUDIO_C },
      { kind: "appointment", record_id: APPT, studio_id: STUDIO_B },
      { kind: "appointment", record_id: "../settings/subscription", studio_id: STUDIO_B },
      { kind: "settings", record_id: APPT, studio_id: STUDIO_B },
    ];
    for (const c of cases) {
      await expect(openRecordInStudioAction(form(c))).rejects.toThrow("REDIRECT:/dashboard");
    }
    expect(mocks.setSelected).not.toHaveBeenCalled();
  });
});
