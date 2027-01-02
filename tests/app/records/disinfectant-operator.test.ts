// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Read = { data: unknown; error: unknown };
const h = vi.hoisted(() => ({
  staff: { data: null, error: null } as { data: unknown; error: unknown },
  saved: { data: null, error: null } as { data: unknown; error: unknown },
  writes: [] as Record<string, unknown>[],
}));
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
    from: (table: string) => {
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "is", "in"]) q[m] = () => q;
      for (const m of ["insert", "update"]) q[m] = (row: Record<string, unknown>) => (h.writes.push(row), q);
      q.maybeSingle = async () => (table === "practitioners" ? h.staff : h.saved);
      q.then = (ok: (v: unknown) => void) => ok({ data: [{ id: "r" }], error: null });
      return q;
    },
  }),
}));

const { addDisinfectantRecordAction: add, updateDisinfectantRecordAction: edit } = await import("@/app/(app)/records/actions");
const { AddDisinfectantForm, EditDisinfectantForm } = await import("@/app/(app)/records/record-forms");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const GONE = "Not saved. That operator is no longer active in this studio. Choose another operator, or choose Other and type the name.";
const UNREAD = "Not saved. We couldn't check the operator. Please try again.";
const NO_NAME = "Not saved. Choose the operator, or choose Other and type the name.";
const FOUND: Read = { data: { id: "chosen", display_name: "Chosen Person", email: "c@example.test" }, error: null };
const NONE: Read = { data: null, error: null };
const FAILED: Read = { data: null, error: { code: "57014" } };

const form = (operator: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries({ record_id: "r", date_prepared: "2027-01-02", disinfectant_name: "Jar", ...operator })) f.set(k, v);
  return f;
};
const savedOperator = (id: string | null, name: string): Read => ({ data: { operator_practitioner_id: id, operator_name: name }, error: null });
beforeEach(() => {
  h.staff = NONE;
  h.saved = savedOperator("saved", "Saved Person");
  h.writes = [];
});

describe.each([["add", add], ["edit", edit]] as const)("%s a disinfectant record", (_n, action) => {
  it.each([
    ["the chosen operator is inactive or not in this studio", { operator_practitioner_id: "chosen" }, NONE, GONE],
    ["the chosen operator cannot be read", { operator_practitioner_id: "chosen" }, FAILED, UNREAD],
    ["a left-over typed name never stands in for the chosen operator", { operator_practitioner_id: "chosen", operator_name: "Typed" }, NONE, GONE],
    ["Other without a name", { operator_practitioner_id: "__other__", operator_name: "  " }, NONE, NO_NAME],
    ["nothing chosen", { operator_practitioner_id: "" }, NONE, NO_NAME],
  ])("refuses and writes nothing: %s", async (_c, operator, staff, error) => {
    h.staff = staff;
    expect(await action(form(operator as Record<string, string>))).toEqual({ ok: false, error });
    expect(h.writes).toEqual([]);
  });
  it("saves the chosen operator, or the typed name", async () => {
    h.staff = FOUND;
    expect(await action(form({ operator_practitioner_id: "chosen" }))).toEqual({ ok: true });
    expect(await action(form({ operator_practitioner_id: "__other__", operator_name: "Typed Person" }))).toEqual({ ok: true });
    expect(h.writes.map((w) => [w.operator_practitioner_id, w.operator_name])).toEqual([["chosen", "Chosen Person"], [null, "Typed Person"]]);
  });
});

describe("add: no operator on the form at all", () => {
  it("is refused, not credited to the person who is signed in", async () => {
    expect(await add(form({}))).toEqual({ ok: false, error: NO_NAME });
    expect(h.writes).toEqual([]);
  });
});

describe("edit: the operator was not changed", () => {
  it.each([
    ["still shown by id, now inactive", "saved", "Saved Person", { operator_practitioner_id: "saved" }],
    ["shown as Other with the saved name, because the person left", "saved", "Saved Person", { operator_practitioner_id: "__other__", operator_name: "Saved Person" }],
    ["saved with a typed name", null, "Typed Person", { operator_practitioner_id: "__other__", operator_name: "Typed Person" }],
    ["never recorded", null, "", { operator_practitioner_id: "__other__", operator_name: "" }],
  ])("keeps the saved operator and name: %s", async (_c, id, name, operator) => {
    h.saved = savedOperator(id, name);
    h.staff = FAILED;
    expect(await edit(form(operator as Record<string, string>))).toEqual({ ok: true });
    expect(h.writes[0]).toMatchObject({ operator_practitioner_id: id, operator_name: name });
  });
  it("refuses when the saved record cannot be read", async () => {
    h.saved = FAILED;
    h.staff = FOUND;
    expect((await edit(form({ operator_practitioner_id: "chosen" }))).ok).toBe(false);
    expect(h.writes).toEqual([]);
  });
});

describe("the form", () => {
  const STAFF = [{ id: "me", name: "Signed-in Person" }, { id: "chosen", name: "Chosen Person" }];
  const record = (id: string | null, name: string) => ({
    id: "r", date_prepared: "2027-01-02", disinfectant_name: "Jar", concentration: "", discard_due_date: null, date_discarded: null,
    operator_practitioner_id: id, operator_name: name, notes: null,
  });
  async function mounted(run: (host: HTMLElement, render: (el: React.ReactElement) => Promise<void>) => Promise<void>) {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
      await run(host, (el) => act(async () => root.render(el)));
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  }
  const posted = (host: HTMLElement) => new FormData(host.querySelector("form")!);

  it("keeps the whole form after a refusal and says why", async () => {
    await mounted(async (host, render) => {
      await render(createElement(AddDisinfectantForm, { action: add, staff: STAFF, currentPractitionerId: "me" }));
      const el = <T extends HTMLElement>(name: string) => host.querySelector<T>(`[name="${name}"]`)!;
      await act(async () => {
        el<HTMLSelectElement>("operator_practitioner_id").value = "chosen";
        el("operator_practitioner_id").dispatchEvent(new Event("change", { bubbles: true }));
      });
      el<HTMLInputElement>("date_prepared").value = "2027-01-02";
      el<HTMLInputElement>("disinfectant_name").value = "Jar";
      await act(async () => host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
      expect(host.querySelector('[role="alert"]')!.textContent).toBe(GONE);
      expect(el<HTMLInputElement>("disinfectant_name").value).toBe("Jar");
      expect(el<HTMLSelectElement>("operator_practitioner_id").value).toBe("chosen");
    });
  });
  it("does not swap in another person when the chosen one leaves the list", async () => {
    await mounted(async (host, render) => {
      const edit_ = (staff: typeof STAFF) => createElement(EditDisinfectantForm, { action: edit, staff, currentPractitionerId: "me", record: record("chosen", "Chosen Person") });
      await render(edit_(STAFF));
      await render(edit_([STAFF[0]!]));
      expect(posted(host).get("operator_practitioner_id")).toBe("chosen");
    });
  });
  it("does not choose the signed-in person for a record with no operator", async () => {
    await mounted(async (host, render) => {
      await render(createElement(EditDisinfectantForm, { action: edit, staff: STAFF, currentPractitionerId: "me", record: record(null, "") }));
      expect(posted(host).get("operator_practitioner_id")).toBe("__other__");
    });
  });
});
