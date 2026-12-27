// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const h = vi.hoisted(() => ({
  client: {} as Record<string, unknown>,
  sessions: [] as Array<Record<string, unknown>>,
  linked: [] as Array<Record<string, unknown>>,
  blocks: [] as Array<Record<string, unknown>>,
  blocksError: null as { code: string } | null,
  appointment: null as Record<string, unknown> | null,
  lookupError: null as { code: string } | null,
}));
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => { throw new Error(`REDIRECT:${url}`); },
  notFound: () => { throw new Error("NOT_FOUND"); },
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => {
      const chain = {
        select: () => chain, eq: () => chain, in: () => chain, is: () => chain,
        order: async () => {
          if (table !== "session_blocks") throw new Error(`unexpected read: ${table}`);
          return h.blocksError ? { data: null, error: h.blocksError } : { data: h.blocks, error: null };
        },
        maybeSingle: async () => ({ data: h.appointment, error: h.lookupError }),
      };
      return chain;
    },
  }),
}));
vi.mock("@/lib/supabase/queries", () => ({
  requirePractitionerWithStudio: async () => ({ practitioner: { id: "practitioner" }, studio: { id: "studio", timezone: "UTC" } }),
}));
vi.mock("@/lib/sessions/new-session-context", () => ({
  getNewSessionContext: async () => ({ linked: h.linked, client: h.client, sessions: h.sessions }),
}));
vi.mock("@/lib/client-pinned-notes/queries", () => ({ getPinnedNotesForClient: async () => [] }));
vi.mock("@/app/(app)/clients/[id]/sessions/new/ModalityPicker", () => ({ ModalityPicker: () => null }));
import NewSessionPage from "@/app/(app)/clients/[id]/sessions/new/page";
import { buildPointOfCareMemory, type PointOfCareBlock } from "@/lib/sessions/point-of-care-memory";

const VISIT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const LONG = `Latex gloves cause hives within minutes. ${"Nickel in some probes. ".repeat(20)}\n\nFrom client intake (Nov 2, 2026):\nTopical anesthetic.`;
const mine = { studio_id: "studio", client_id: "client", practitioner_id: "practitioner", practitioner: { display_name: "Robin Vale", active: true } };
const PLAN = "Look over the chin before choosing the level.";
const last = { id: "last", started_at: "2026-11-24T14:00:00Z", modality: "electrolysis", record_status: "draft", deleted_at: null, appointment_id: null, next_session_note: null, electrolysis_entries: [], laser_entries: [] };
const area = (name: string, laterality: string) => [{ id: name, area: name, laterality, display_order: 0, created_at: null }];
const NECK = `Skin was red for two days. ${"Start one level lower. ".repeat(12)}`.trim();
const CAUTIONED = [
  { id: "b2", session_id: "last", sort_order: 2, structured_areas: area("Upper lip", "bilateral"), caution_for_next_session: true, caution_note: null },
  { id: "b1", session_id: "last", sort_order: 1, structured_areas: area("Neck", "left"), caution_for_next_session: false, caution_note: NECK },
  { id: "b3", session_id: "last", sort_order: 3, structured_areas: area("Chin", "midline"), caution_for_next_session: false, caution_note: null },
];
const CAUTIONS = `Left Neck: ${NECK}\nBilateral Upper lip: flagged to watch.`;

async function open(appointmentId?: string) {
  document.body.innerHTML = renderToStaticMarkup(await NewSessionPage({
    params: Promise.resolve({ id: "client" }),
    searchParams: Promise.resolve(appointmentId ? { appointment_id: appointmentId } : {}),
  }));
}
const byId = (id: string) => document.querySelector(`[data-testid="${id}"]`);
const ALLERGIES = "Clinical caution · Allergies";
const WATCH = "Clinical caution · Watch today";
const boxOf = (title: string) => [...document.querySelectorAll("h2")].find((e) => e.textContent === title)?.closest("section") ?? null;
const text = (title: string) => boxOf(title)?.querySelector("p")?.textContent;
const blueBox = () => [...document.querySelectorAll("h3")].find((e) => e.textContent === "From last visit, for today")?.closest("section") ?? null;
const follows = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

beforeEach(() => {
  h.client = { id: "client", name: "Jorah Underbough", allergies: LONG };
  h.sessions = [last];
  h.linked = [];
  h.blocks = CAUTIONED;
  h.blocksError = null;
  h.appointment = mine;
  h.lookupError = null;
  vi.spyOn(console, "error").mockImplementation(() => {});
});

const CASES: Array<{ name: string; visit?: string; refused: string | null; set?: () => void }> = [
  { name: "a walk-in", refused: null },
  { name: "a booked visit", visit: VISIT, refused: null },
  { name: "a visit that is no longer there", visit: VISIT, refused: "appointment_missing", set: () => { h.appointment = null; } },
  { name: "a visit of another practitioner", visit: VISIT, refused: "assigned_elsewhere", set: () => { h.appointment = { ...mine, practitioner_id: "other" }; } },
  { name: "a visit of another client", visit: VISIT, refused: "other_client", set: () => { h.appointment = { ...mine, client_id: "other" }; } },
  { name: "a visit that could not be checked", visit: VISIT, refused: "check_failed", set: () => { h.appointment = null; h.lookupError = { code: "57014" }; } },
];

describe.each(CASES)("the page where a visit starts, $name", ({ visit, refused, set }) => {
  beforeEach(() => set?.());

  it("shows the allergies on file, then the cautions of the last visit, complete and first", async () => {
    await open(visit);
    expect(byId("session-start-refusal")?.getAttribute("data-refusal") ?? null).toBe(refused);
    const warnings = document.querySelector("header")!.nextElementSibling!;
    expect([...warnings.querySelectorAll("section")].map((s) => [s.querySelector("h2")?.textContent, s.querySelector("p")?.textContent])).toEqual([
      [ALLERGIES, LONG],
      [WATCH, CAUTIONS],
    ]);
    const next = byId("session-start-refusal") ?? document.querySelector("#choose-modality")!;
    expect(follows(warnings, next)).toBe(true);
  });

  it("says so when the last visit could not be read", async () => {
    h.blocksError = { code: "57014" };
    await open(visit);
    expect(text(WATCH)).toBe("Could not load cautions from the last visit. Reload to try again.");
    expect(text(ALLERGIES)).toBe(LONG);
  });
});

describe("the page where a visit starts", () => {
  it("keeps a colleague’s linked chart behind the assignment check and still shows the client’s cautions", async () => {
    h.linked = [{ id: "older-paid-chart", appointment_id: VISIT, deleted_at: null }];
    h.appointment = { ...mine, practitioner_id: "other" };
    await open(VISIT);
    expect(byId("session-start-refusal")?.getAttribute("data-refusal")).toBe("assigned_elsewhere");
    expect(document.body.innerHTML).not.toContain("older-paid-chart");
    expect(text(WATCH)).toBe(CAUTIONS);
  });

  it("uses the words and the order of the chart for the cautions", async () => {
    await open();
    const chart = buildPointOfCareMemory({ session: last, blocks: CAUTIONED as unknown as PointOfCareBlock[] }).watchLines;
    expect(text(WATCH)).toBe(chart.join("\n"));
  });

  it("shows a caution also when no allergy is on file", async () => {
    h.client.allergies = null;
    await open();
    expect(boxOf(ALLERGIES)).toBeNull();
    expect(document.querySelector("header")?.nextElementSibling?.contains(boxOf(WATCH))).toBe(true);
  });

  it("does not repeat the cautions in the box of the last visit, and keeps the plan there", async () => {
    h.sessions = [{ ...last, next_session_note: PLAN }];
    await open();
    expect(document.body.textContent!.split("flagged to watch.")).toHaveLength(2);
    expect(document.body.textContent!.split(NECK)).toHaveLength(2);
    expect(blueBox()?.textContent).toBe(`From last visit, for todayPlan: ${PLAN}`);
    expect(blueBox()?.closest("aside")?.textContent).toContain("Last charted treatment");
  });

  it("leaves no empty box behind when the last visit has a caution and no plan", async () => {
    await open();
    expect(text(WATCH)).toBe(CAUTIONS);
    expect(blueBox()).toBeNull();
    expect(document.querySelector("aside")?.textContent).toContain("Last charted treatment");
  });

  it("says so when the allergies did not come with the client", async () => {
    delete h.client.allergies;
    await open();
    expect(text(ALLERGIES)).toBe("Could not load allergies on file. Reload to try again.");
  });

  it.each([null, "", "  \n "])("adds nothing when there is no allergy (%j) and no caution", async (allergies) => {
    h.client.allergies = allergies;
    h.sessions = [{ ...last, next_session_note: PLAN }];
    h.blocks = [CAUTIONED[2]];
    await open();
    expect(document.querySelector("header")?.nextElementSibling?.querySelector("#choose-modality")).not.toBeNull();
    expect(document.body.textContent).not.toContain("Clinical caution");
    expect(blueBox()?.textContent).toBe(`From last visit, for todayPlan: ${PLAN}`);
  });
});
