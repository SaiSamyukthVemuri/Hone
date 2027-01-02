// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ writes: [] as Record<string, unknown>[] }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({
    practitioner: { id: "me", role: "owner", display_name: "Signed-in Person", email: "me@example.test" },
    studio: { id: "s" },
  }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: () => {
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "is", "in"]) q[m] = () => q;
      for (const m of ["insert", "update"]) q[m] = (row: Record<string, unknown>) => (h.writes.push(row), q);
      q.maybeSingle = async () => ({ data: { id: "p", display_name: "Chosen Person", email: "p@example.test", operator_practitioner_id: "p", operator_name: "Chosen Person" }, error: null });
      q.then = (ok: (v: unknown) => void) => ok({ data: [{ id: "r" }], error: null });
      return q;
    },
  }),
}));

const actions = await import("@/app/(app)/records/actions");
const { AddExposureIncidentForm } = await import("@/app/(app)/records/record-forms");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const BASE = {
  incident: { record_id: "r", incident_date: "2027-01-02", exposed_person_full_name: "Test Person" },
  sterile: { record_id: "r", date_purchased: "2027-01-02", item_description: "Probes" },
  disinfectant: { record_id: "r", date_prepared: "2027-01-02", disinfectant_name: "Jar", operator_practitioner_id: "p" },
};
const ACTIONS = {
  incident: [actions.addExposureIncidentRecordAction, actions.updateExposureIncidentRecordAction],
  sterile: [actions.addSterileItemRecordAction, actions.updateSterileItemRecordAction],
  disinfectant: [actions.addDisinfectantRecordAction, actions.updateDisinfectantRecordAction],
};
type Kind = keyof typeof BASE;
const form = (o: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(o)) f.set(k, v);
  return f;
};
beforeEach(() => {
  h.writes = [];
});

const FIELDS: [Kind, string, string, number][] = [
  ["incident", "exposure_details", "How the exposure occurred", 10_000],
  ["incident", "action_taken", "Action taken", 10_000],
  ["incident", "notes", "Notes", 10_000],
  ["incident", "exposed_person_full_name", "Exposed person's full name", 200],
  ["incident", "exposed_person_address", "Address", 400],
  ["incident", "exposed_person_phone", "Phone", 60],
  ["incident", "staff_involved_name", "Staff involved", 200],
  ["sterile", "item_description", "Item description", 300],
  ["sterile", "manufacturer_name", "Manufacturer name", 200],
  ["sterile", "amount_purchased", "Amount purchased", 100],
  ["sterile", "lot_number", "Lot #", 120],
  ["sterile", "notes", "Notes", 10_000],
  ["disinfectant", "disinfectant_name", "Disinfectant name", 200],
  ["disinfectant", "concentration", "Concentration", 100],
  ["disinfectant", "notes", "Notes", 10_000],
];

describe.each(FIELDS)("%s %s", (kind, field, label, max) => {
  it.each([["add", 0], ["edit", 1]] as const)("%s: saves the longest allowed text whole and refuses one character more", async (_n, i) => {
    const act = ACTIONS[kind][i];
    const longest = "x".repeat(max - 4) + " END";
    expect(await act(form({ ...BASE[kind], [field]: longest }))).toEqual({ ok: true });
    expect(h.writes[0]![field]).toBe(longest);
    h.writes = [];
    const count = (n: number) => n.toLocaleString("en-US");
    expect(await act(form({ ...BASE[kind], [field]: `${longest}!` }))).toEqual({
      ok: false,
      error: `Not saved. “${label}” is too long: ${count(max + 1)} characters, and the limit is ${count(max)}. Shorten it and save again.`,
    });
    expect(h.writes).toEqual([]);
  });
});

it("a typed operator name that is too long is refused", async () => {
  const typed = { ...BASE.disinfectant, operator_practitioner_id: "__other__", operator_name: "x".repeat(201) };
  for (const act of ACTIONS.disinfectant) expect((await act(form(typed))).ok).toBe(false);
  expect(h.writes).toEqual([]);
});

it("counts a line break as one character, however the browser sent it", async () => {
  const text = "x\r\n".repeat(5_000);
  expect(await actions.addExposureIncidentRecordAction(form({ ...BASE.incident, exposure_details: text }))).toEqual({ ok: true });
});

it("keeps what was typed on the form after a refusal, and says why", async () => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(AddExposureIncidentForm, { action: actions.addExposureIncidentRecordAction, clients: [], staff: [] })));
    const el = <T extends HTMLElement>(name: string) => host.querySelector<T>(`[name="${name}"]`)!;
    const long = "y".repeat(10_001);
    el<HTMLInputElement>("incident_date").value = "2027-01-02";
    el<HTMLInputElement>("exposed_person_full_name").value = "Test Person";
    el<HTMLTextAreaElement>("exposure_details").value = long;
    await act(async () => host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(h.writes).toEqual([]);
    expect(host.querySelector('[role="alert"]')!.textContent).toContain("“How the exposure occurred” is too long");
    expect(el<HTMLTextAreaElement>("exposure_details").value).toBe(long);
    expect(el<HTMLInputElement>("exposed_person_full_name").value).toBe("Test Person");
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});
