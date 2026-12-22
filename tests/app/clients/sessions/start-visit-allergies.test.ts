// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const h = vi.hoisted(() => ({
  client: {} as Record<string, unknown>,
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
    from: () => {
      const chain = { select: () => chain, eq: () => chain, maybeSingle: async () => ({ data: h.appointment, error: h.lookupError }) };
      return chain;
    },
  }),
}));
vi.mock("@/lib/supabase/queries", () => ({
  requirePractitionerWithStudio: async () => ({ practitioner: { id: "practitioner" }, studio: { id: "studio", timezone: "UTC" } }),
  getClientById: async () => ({ client: h.client, sessions: [] }),
}));
vi.mock("@/lib/client-pinned-notes/queries", () => ({ getPinnedNotesForClient: async () => [] }));
vi.mock("@/app/(app)/clients/[id]/sessions/new/ModalityPicker", () => ({ ModalityPicker: () => null }));
import NewSessionPage from "@/app/(app)/clients/[id]/sessions/new/page";

const VISIT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const LONG = `Latex gloves cause hives within minutes. ${"Nickel in some probes. ".repeat(20)}\n\nFrom client intake (Nov 2, 2026):\nTopical anesthetic.`;
const mine = { studio_id: "studio", client_id: "client", practitioner_id: "practitioner", practitioner: { display_name: "Robin Vale", active: true } };

async function open(appointmentId?: string) {
  document.body.innerHTML = renderToStaticMarkup(await NewSessionPage({
    params: Promise.resolve({ id: "client" }),
    searchParams: Promise.resolve(appointmentId ? { appointment_id: appointmentId } : {}),
  }));
  return document.querySelector('[data-testid="new-session-allergies"]');
}

beforeEach(() => {
  h.client = { id: "client", name: "Jorah Underbough", allergies: LONG };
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

describe("the page where a visit starts shows the allergies on file first", () => {
  it.each(CASES)("$name: the full text stands directly under the header", async ({ visit, refused, set }) => {
    set?.();
    const box = await open(visit);
    expect(document.querySelector('[data-testid="session-start-refusal"]')?.getAttribute("data-refusal") ?? null).toBe(refused);
    expect(box?.querySelector("h2")?.textContent).toBe("Clinical caution · Allergies");
    expect(box?.querySelector("p")?.textContent).toBe(LONG);
    expect(box?.previousElementSibling?.tagName).toBe("HEADER");
  });

  it("says so when the allergies did not come with the client", async () => {
    delete h.client.allergies;
    expect((await open())?.querySelector("p")?.textContent).toBe("Could not load allergies on file. Reload to try again.");
  });

  it.each([null, "", "  \n "])("adds nothing when none are on file (%j)", async (allergies) => {
    h.client.allergies = allergies;
    expect(await open()).toBeNull();
    expect(document.querySelector("h1")?.textContent).toBe("Walk-in session");
  });
});
