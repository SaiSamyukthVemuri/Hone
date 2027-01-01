// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  client: {} as Record<string, unknown>,
  session: {} as Record<string, unknown>,
  sessions: [] as Record<string, unknown>[],
  editorReads: [] as string[],
  missingBlocks: false,
  blocks: { data: [], error: null } as { data: unknown[] | null; error: { code: string } | null },
  copySource: { data: null, error: null } as { data: unknown; error: { code: string } | null },
  note: { note: null, unavailable: false, session: null } as { note: string | null; unavailable: boolean; session: null },
  view: "new" as "new" | "current",
  auditGate: null as Promise<void> | null,
  metadata: vi.fn(),
  pinned: vi.fn(),
  role: "practitioner",
  billed: vi.fn(),
  ledger: vi.fn(),
  paymentStates: vi.fn(),
  linkable: vi.fn(),
  plan: null as Record<string, unknown> | null,
}));
const swap = vi.hoisted(() => async (orig: () => Promise<unknown>, own: Record<string, unknown>) => ({ ...((await orig()) as Record<string, unknown>), ...own }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/clients/c1/sessions/s1",
  notFound: () => { throw new Error("notFound"); },
  redirect: () => { throw new Error("redirect"); },
}));
vi.mock("@/lib/supabase/queries", (orig) => swap(orig, {
  requirePractitionerWithStudio: async () => ({
    practitioner: { id: "p1", role: state.role, display_name: "Test Practitioner", default_machine_frequency: null },
    studio: { id: "st1", name: "Test Studio", timezone: "America/Toronto", owner_email: null, postcare_delivery_mode: "manual" },
  }),
  getClientById: async () => ({ client: state.client, pricing: [], sessions: state.sessions, practitioners: [], attributionRoster: [] }),
  getSessionForClient: async () => state.session,
  getSessionWithBlocks: async () => state.missingBlocks ? null : { blocks: [], orphan_entries: [] },
  getPriorLaserSessionCount: async () => 0,
  getSessionAudit: async () => {
    if (state.auditGate) await state.auditGate;
    return [];
  },
  getRequestUserMetadata: state.metadata,
}));
vi.mock("@/lib/supabase/server", (orig) => swap(orig, { createClient: async () => db }));
vi.mock("@/lib/client-pinned-notes/queries", (orig) => swap(orig, { getPinnedNotesForClient: state.pinned }));
vi.mock("@/lib/billing/visit-payments", (orig) => swap(orig, { visitIsBilled: state.billed, loadVisitLedger: state.ledger }));
vi.mock("@/lib/billing/appointment-payment-state", (orig) => swap(orig, { getAppointmentPaymentStates: state.paymentStates }));
vi.mock("@/lib/billing/session-payment-eligibility", (orig) => swap(orig, { getSessionPaymentEligibility: async () => null }));
vi.mock("@/lib/billing/authoritative-session-payment", (orig) => swap(orig, { getAuthoritativeSessionPaymentAmount: async () => null }));
vi.mock("@/lib/billing/tax/sale-tax-rate-server", (orig) => swap(orig, { getAppointmentSaleTax: async () => null }));
vi.mock("@/lib/billing/appointment-settlement", (orig) => swap(orig, { getAppointmentSettlements: async () => null }));
vi.mock("@/lib/sessions/link-chart-candidates", (orig) => swap(orig, { loadLinkableVisits: state.linkable }));
vi.mock("@/lib/treatment-plans/queries", (orig) => swap(orig, {
  getActiveTreatmentPlansForClient: async () => [],
  getTreatmentPlanWithCount: async () => state.plan,
}));
vi.mock("@/lib/treatment-time/queries", (orig) => swap(orig, { getSessionNumberForClient: async () => null }));
vi.mock("@/lib/record-keeping/queries", (orig) => swap(orig, {
  getProbeLotInventory: async () => [],
  getProbeLotSuggestions: async () => ({ byKey: {}, byLabel: {} }),
}));
vi.mock("@/lib/machines/multiplex-offer", (orig) => swap(orig, { loadMultiplexOffer: async () => null }));
vi.mock("@/lib/machines/studio-machine-settings", (orig) => swap(orig, { readStudioMachineSettings: async () => null }));
vi.mock("@/lib/clinical-notes/section-data", (orig) => swap(orig, { buildClinicalNoteSections: async () => [] }));
vi.mock("@/lib/sessions/previous-visit-note", (orig) => swap(orig, { loadPreviousVisitNote: async () => state.note }));
vi.mock("@/lib/sessions/chart-completion", (orig) => swap(orig, { chartEditedAfterCompletion: async () => false }));
vi.mock("@/lib/charting/page-view", (orig) => swap(orig, {
  chartingViewForPage: async (readMetadata: () => Promise<unknown>) => {
    await readMetadata();
    return state.view;
  },
}));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/session-photos", (orig) => swap(orig, { signedSessionPhotos: async () => [] }));

import * as sessions from "@/lib/supabase/queries";
import * as plans from "@/lib/treatment-plans/queries";
import * as treatmentTime from "@/lib/treatment-time/queries";
import SessionDetailPage from "@/app/(app)/clients/[id]/sessions/[sessionId]/page";

function queryResponse({ data, error }: typeof state.copySource) {
  return error ? Response.json(error, { status: 400 }) : Response.json(data);
}

async function chartFetch(request: RequestInfo | URL) {
  const url = new URL(request instanceof Request ? request.url : String(request));
  switch (url.pathname.split("/").at(-1)) {
    case "sessions": {
      const select = url.searchParams.get("select");
      state.editorReads.push(select?.includes("zone") ? "counts" : "recent");
      return Response.json([select?.includes("electrolysis_entries")
        ? { id: "s0", electrolysis_entries: [{ id: "e0", area: "Chin" }] }
        : { id: "s0", laser_entries: [{ id: "l0", zone: "Chin", observation_notes: "Previous laser note" }] }]);
    }
    case "client_tags":
      state.editorReads.push("tags");
      return Response.json([{ label: "Synthetic tag" }]);
    case "whole_session_copy_source_descriptor":
      state.editorReads.push("copy");
      return queryResponse(state.copySource);
    case "session_blocks":
      return queryResponse(state.blocks);
    case "appointments":
      return Response.json([{
        duration_minutes: 30, status: "confirmed", starts_at: "2026-11-20T15:00:00Z", ends_at: "2026-11-20T15:30:00Z",
        service: { name: "Test service", price_cents: 4000, modality: state.session.modality },
        practitioner: { display_name: "Test Practitioner" },
      }]);
    default:
      return Response.json(url.pathname.includes("/rpc/") ? null : []);
  }
}

const db = createClient("https://chart.example.test", "synthetic-key", {
  auth: { autoRefreshToken: false, persistSession: false },
  global: { fetch: chartFetch },
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Element.prototype.scrollIntoView = vi.fn();

const CSS = readFileSync("app/(app)/clients/[id]/sessions/[sessionId]/workspace.module.css", "utf8");
const NAME = "Synthetic Client With A Rather Long Name";
const ALLERGY = "Latex, synthetic value";
const CAUTION = "Skin stayed red for two days, synthetic value";
const LONG = Array.from({ length: 60 }, (_, i) => `Item ${i + 1} of a long synthetic list`).join(", ") + ". Last words of the list.";

const session = (own: Record<string, unknown> = {}) => ({
  id: "s1", studio_id: "st1", client_id: "c1", practitioner_id: "p1", performed_by_practitioner_id: null, modality: "electrolysis",
  started_at: "2026-11-20T15:00:00Z", started_at_original: "2026-11-20T15:00:00Z", created_at: "2026-11-20T15:00:00Z", record_status: "draft",
  deleted_at: null, treatment_plan_id: "tp1", appointment_id: "ap1", next_session_note: null, aftercare_and_risks_explained_at: null,
  chart_completed_at: null, chart_completion_tracked: true, electrolysis_entries: [], laser_entries: [], ...own,
});
const lastVisit = () => {
  state.sessions = [session({ id: "s0", started_at: "2026-10-20T15:00:00Z", appointment_id: null })];
  state.blocks = { data: [{ id: "b0", session_id: "s0", sort_order: 1, primary_area: "Chin", side: "center", mode: "blend", minutes_performed: 12, caution_for_next_session: true, caution_note: CAUTION, structured_areas: [] }], error: null };
};

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  state.client = { id: "c1", studio_id: "st1", name: NAME, preferred_name: null, email: null, allergies: null };
  state.session = session();
  state.sessions = [];
  state.editorReads = [];
  state.missingBlocks = false;
  state.blocks = { data: [], error: null };
  state.copySource = { data: null, error: null };
  state.note = { note: null, unavailable: false, session: null };
  state.view = "new";
  state.auditGate = null;
  state.metadata.mockReset().mockResolvedValue({});
  state.pinned.mockReset().mockResolvedValue([]);
  state.role = "practitioner";
  state.billed.mockReset().mockResolvedValue(false);
  state.ledger.mockReset().mockResolvedValue({ ok: false });
  state.paymentStates.mockReset().mockResolvedValue(new Map());
  state.linkable.mockReset().mockResolvedValue([]);
  state.plan = { id: "tp1", name: "Synthetic plan", status: "active", suggested_visit_count: 10, attached_count: 2, primary_area: "Chin", treatment_areas: ["Chin"], estimated_timeline_months_min: null, estimated_timeline_months_max: null, budget_notes: null, practitioner_notes: null };
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

const readChart = () => SessionDetailPage({ params: Promise.resolve({ id: "c1", sessionId: "s1" }) });
const open = async () => {
  const node = await readChart();
  await act(async () => root.render(node));
};
const warnings = () => host.querySelector<HTMLElement>('[data-testid="chart-warnings"]');
const timesShown = (text: string) => (host.textContent ?? "").split(text).length - 1;
const follows = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

const CHARTS = {
  "a booked electrolysis chart": {},
  "a walk-in": { appointment_id: null },
  "a laser chart": { modality: "laser" },
  "an archived chart": { record_status: "finalized" },
};

it("reads the saved view and pinned notes while audit is pending, but waits for the complete chart", async () => {
  let release!: () => void;
  state.auditGate = new Promise<void>((resolve) => { release = resolve; });
  let finished = false;
  const page = readChart().then(() => { finished = true; });
  try {
    await vi.waitFor(() => {
      expect(state.pinned).toHaveBeenCalledWith("st1", "c1");
      expect(state.metadata).toHaveBeenCalledTimes(1);
    });
    expect(finished).toBe(false);
  } finally {
    release();
    await page;
  }
  expect(finished).toBe(true);
  expect(state.billed).not.toHaveBeenCalled();
  expect(state.ledger).not.toHaveBeenCalled();
  expect(state.paymentStates).not.toHaveBeenCalled();
  expect(state.linkable).not.toHaveBeenCalled();
});

it.each([true, false])("checks the owner's bill before requesting any ledger (billed %s)", async (billed) => {
  state.role = "owner";
  let resolveBill!: (value: boolean) => void;
  state.billed.mockReturnValueOnce(new Promise<boolean>((resolve) => { resolveBill = resolve; }));
  const page = readChart();
  try {
    await vi.waitFor(() => {
      expect(state.billed).toHaveBeenCalledWith("st1", "ap1");
      expect(state.paymentStates).toHaveBeenCalledWith("st1", ["ap1"], "America/Toronto", true);
    });
    expect(state.ledger).not.toHaveBeenCalled();
  } finally {
    resolveBill(billed);
    await page;
  }
  expect(state.ledger).toHaveBeenCalledTimes(billed ? 1 : 0);
  if (billed) expect(state.ledger).toHaveBeenCalledWith("st1", "ap1");
  expect(state.linkable).not.toHaveBeenCalled();
});

it.each(["draft", "finalized", "void"])("limits walk-in visit candidates to an owner's open chart (%s)", async (status) => {
  state.role = "owner";
  state.session = session({ appointment_id: null, record_status: status });
  await readChart();
  expect(state.linkable).toHaveBeenCalledTimes(status === "draft" ? 1 : 0);
  expect(state.billed).not.toHaveBeenCalled();
  expect(state.ledger).not.toHaveBeenCalled();
  expect(state.paymentStates).not.toHaveBeenCalled();
});

describe.each(["new", "current"] as const)("the chart in the %s view", (view) => {
  beforeEach(() => { state.view = view; });

  it.each(Object.entries(CHARTS))("%s shows the allergies on file under the client's name, before anything to fill in", async (_kind, own) => {
    state.session = session(own);
    state.client.allergies = ALLERGY;
    await open();
    expect(timesShown(ALLERGY)).toBe(1);
    const box = warnings()!;
    expect(box.textContent).toContain("Clinical caution · Allergies");
    expect(box.textContent).toContain(ALLERGY);
    expect(box.closest("details, [hidden], [aria-hidden]")).toBeNull();
    const heading = host.querySelector("h1")!;
    expect(heading.textContent).toContain(NAME);
    expect(follows(heading, box)).toBe(true);
    expect(box.previousElementSibling!.contains(heading)).toBe(true);
    const plan = [...host.querySelectorAll("*")].find((el) => el.children.length === 0 && el.textContent?.includes("Synthetic plan"))!;
    expect(follows(box, plan)).toBe(true);
    for (const field of host.querySelectorAll("input, textarea, select, form")) expect(follows(box, field)).toBe(true);
  });

  it("shows a long allergy text in full", async () => {
    state.client.allergies = LONG;
    await open();
    expect(warnings()!.textContent).toContain(LONG);
    expect(warnings()!.innerHTML).not.toMatch(/truncate|line-clamp|overflow-hidden|max-h-/);
  });

  it("then shows the cautions from the last visit, once on the page", async () => {
    state.client.allergies = ALLERGY;
    lastVisit();
    await open();
    expect(timesShown(CAUTION)).toBe(1);
    const cautions = host.querySelector('[data-testid="previous-treatment-cautions"]')!;
    expect(warnings()!.contains(cautions)).toBe(true);
    expect(cautions.textContent).toContain(`Chin: ${CAUTION}`);
    expect(cautions.className).toBe(host.querySelector('[data-testid="chart-allergies"]')!.className);
    expect(cautions.className).toContain("rose");
    expect(follows(host.querySelector('[data-testid="chart-allergies"]')!, cautions)).toBe(true);
  });

  it("shows the cautions from the last visit when no allergy is on file", async () => {
    lastVisit();
    await open();
    expect(warnings()!.textContent).toContain(CAUTION);
    expect(host.querySelector('[data-testid="chart-allergies"]')).toBeNull();
  });

  it.each([null, "", "  \n "])("adds nothing when none are on file (%j)", async (none) => {
    state.client.allergies = none;
    await open();
    expect(host.querySelector("h1")!.textContent).toContain(NAME);
    expect(warnings()).toBeNull();
    expect(host.textContent).not.toMatch(/allerg/i);
  });

  it("says so when the allergies did not come with the client", async () => {
    delete state.client.allergies;
    await open();
    expect(warnings()!.textContent).toContain("Could not load allergies on file. Reload to try again.");
  });

  it("says so when the last visit cannot be read, and still shows the allergies", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    state.client.allergies = ALLERGY;
    lastVisit();
    state.blocks = { data: null, error: { code: "57014" } };
    await open();
    expect(warnings()!.textContent).toContain(ALLERGY);
    expect(warnings()!.textContent).toContain("Could not load cautions from the last visit. Reload to try again.");
  });
});

describe("chart editor requests", () => {
  const button = (text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === text);

  it.each([
    ["laser", "finalized", []],
    ["laser", "void", []],
    ["electrolysis", "finalized", ["tags"]],
    ["electrolysis", "void", ["tags"]],
  ] as const)("skips unused editor reads for %s charts marked %s", async (modality, record_status, reads) => {
    state.session = session({ modality, record_status });
    await open();
    expect(host.textContent).toContain("Archived record");
    expect(button("Copy from last session")).toBeUndefined();
    expect(state.editorReads).toEqual(reads);
  });

  it.each([null, "2026-11-20T15:30:00Z"])("keeps laser numbering and copy with completion %s", async (chart_completed_at) => {
    state.session = session({ modality: "laser", chart_completed_at });
    await open();
    await act(async () => button("Chin")!.click());
    expect(host.querySelector<HTMLInputElement>('#chart-treatment input[type="number"]')?.value).toBe("2");
    await act(async () => button("Copy from last session")!.click());
    expect(host.querySelector<HTMLTextAreaElement>("#chart-treatment textarea")?.value).toBe("Previous laser note");
    expect(state.editorReads.sort()).toEqual(["counts", "recent"]);
  });

  it.each([null, "2026-11-20T15:30:00Z"])("keeps electrolysis copy with completion %s", async (chart_completed_at) => {
    state.view = "current";
    state.session = session({ chart_completed_at });
    state.copySource.data = { eligible: true };
    await open();
    expect(host.querySelector('[data-testid="copy-previous-preview"]')).not.toBeNull();
    expect(state.editorReads.sort()).toEqual(["copy", "recent", "tags"]);
  });

  it("keeps the previous entry when the electrolysis session disappears on the block read", async () => {
    state.missingBlocks = true;
    await open();
    expect(button("Copy from last session")?.disabled).toBe(false);
  });
});

describe("the note from the last visit when it cannot be read", () => {
  it("is never called missing, although the last visit itself was read", async () => {
    lastVisit();
    state.note = { note: null, unavailable: true, session: null };
    await open();
    expect(host.textContent).toContain("Could not load the note from the last visit. Reload to try again.");
    expect(host.querySelector('[data-testid="last-visit"]')!.textContent).toContain("The note could not be loaded.");
    expect(host.textContent).not.toContain("No note was left for today.");
  });
});

describe("Copy last visit when the read for all its areas fails", () => {
  it("stays there, still copies one treatment, and says that all areas cannot be copied at once", async () => {
    lastVisit();
    state.blocks.data!.push({ ...(state.blocks.data![0] as object), id: "b1", sort_order: 2, primary_area: "Neck" });
    state.copySource = { data: null, error: { code: "57014" } };
    await open();
    const copy = host.querySelector<HTMLButtonElement>('[data-testid="copy-last-visit"]')!;
    expect(copy.disabled).toBe(false);
    await act(async () => copy.click());
    expect(document.querySelectorAll('[data-testid="reuse-choice"]')).toHaveLength(2);
    expect(document.querySelector('[data-testid="bring-last-visit-unavailable"]')?.textContent).toContain("Reload to try again.");
  });
});

describe("the action bar can never lie over the warnings", () => {
  it("stays inside the part of the page that starts below the header", async () => {
    state.client.allergies = ALLERGY;
    await open();
    const bar = [...host.querySelectorAll("button")].filter((b) => b.textContent === "Finish chart").at(-1)!;
    const below = [...host.querySelectorAll("div")].find((el) => el.className.includes("belowHeader"))!;
    expect(below.contains(bar)).toBe(true);
    expect(below.contains(warnings())).toBe(false);
    expect(follows(warnings()!, below)).toBe(true);
  });

  it("gives that part its own box in the new view only when a warning is shown", () => {
    expect(CSS).toMatch(/\.actions \{\s*position: sticky;\s*bottom: 0;/);
    expect(CSS).toContain(".belowHeader { display: contents; }");
    expect(CSS).toMatch(/\[data-charting-view="new"\] \.page:has\(\.warnings\) > \.belowHeader \{ display: flex; flex-direction: column; gap: 1rem; min-width: 0; \}/);
  });
});

describe("session totals in the chart header", () => {
  function watchCounts() {
    const total = vi.spyOn(treatmentTime, "getSessionNumberForClient").mockResolvedValue({
      sessionNumber: 3, totalMinutesBefore: 45,
    });
    const priorLaser = vi.spyOn(sessions, "getPriorLaserSessionCount").mockResolvedValue(2);
    return { total, priorLaser };
  }

  it.each(["electrolysis", "laser"])("shows the attached plan without reading header counts for %s", async (modality) => {
    state.session = session({ modality });
    const { total, priorLaser } = watchCounts();
    const attached = vi.spyOn(plans, "getTreatmentPlanWithCount");
    const active = vi.spyOn(plans, "getActiveTreatmentPlansForClient");
    await open();
    expect(host.textContent).toContain("Synthetic plan");
    expect(attached).toHaveBeenCalledTimes(1);
    expect(active).toHaveBeenCalledTimes(1);
    expect(total).not.toHaveBeenCalled();
    expect(priorLaser).not.toHaveBeenCalled();
  });

  it.each([null, "missing"])("shows both counts when plan ID %s yields no plan", async (treatment_plan_id) => {
    state.view = "current";
    state.session = session({ treatment_plan_id });
    state.plan = null;
    const { total, priorLaser } = watchCounts();
    const attached = vi.spyOn(plans, "getTreatmentPlanWithCount");
    await open();
    expect(host.textContent).toContain("Electrolysis session 3 for Synthetic · 2 laser sessions previously");
    expect(attached).toHaveBeenCalledTimes(treatment_plan_id ? 1 : 0);
    expect(total).toHaveBeenCalledTimes(1);
    expect(priorLaser).toHaveBeenCalledTimes(1);
  });

  it("propagates a failed plan read without starting the fallback", async () => {
    const { total, priorLaser } = watchCounts();
    const error = new Error("plan unavailable");
    vi.spyOn(plans, "getTreatmentPlanWithCount").mockRejectedValue(error);
    await expect(open()).rejects.toBe(error);
    expect(total).not.toHaveBeenCalled();
    expect(priorLaser).not.toHaveBeenCalled();
  });

  it("propagates a failed count after a missing plan", async () => {
    state.plan = null;
    const error = new Error("count unavailable");
    vi.spyOn(sessions, "getPriorLaserSessionCount").mockRejectedValue(error);
    await expect(open()).rejects.toBe(error);
  });
});
