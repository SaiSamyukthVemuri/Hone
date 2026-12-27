// @vitest-environment jsdom
import { act } from "react";
import { createRoot, hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import RecordsPage from "@/app/(app)/records/page";
import { PROBE_OPTIONS } from "@/lib/probes";

const save = vi.fn();
const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("@/lib/supabase/queries", () => ({
  requirePractitionerWithStudio: async () => ({
    studio: { id: "studio", name: "Studio", timezone: "UTC" },
    practitioner: { id: "staff", role: "practitioner" },
  }),
}));
vi.mock("@/app/(app)/records/actions", () => ({
  setSterileItemUsedUpAction: vi.fn(),
  updateSterileItemRecordAction: (data: FormData) => save(data),
}));
vi.mock("@/lib/record-keeping/queries", () => ({
  normalizeLotSearch: () => null,
  normalizeProcedureRecordFilter: () => ({}),
  getAuditEventsByRecord: async () => ({ byRecord: new Map(), unavailableRecordIds: new Set(["B"]) }),
  getSterileItemRecords: async () => ["A", "B"].map((id) => ({
    id, item_description: "Probes", date_purchased: "2026-01-02", lot_number: id,
    manufacturer_name: "Ballet", probe_key: PROBE_OPTIONS[1].key,
    date_discarded: null, used_up_on: null, expiry_date: null, notes: "Original",
  })),
}));

const page = () => RecordsPage({ searchParams: Promise.resolve({ section: "sterile" }) });
const host = document.createElement("div");
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  document.body.append(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("Sterile Items purchase log", () => {
  it("mounts just the requested editor on client navigation and keeps its draft across toggles and refresh", async () => {
    root = createRoot(host);
    await act(async () => root.render(await page()));
    const row = host.querySelectorAll("li")[1];
    const [details, edit, history] = row.querySelectorAll("summary");
    await act(() => details.click());
    await act(() => history.click());
    expect(row.textContent).toContain("History could not be loaded");
    expect(host.querySelectorAll("li form")).toHaveLength(0);

    edit.focus();
    await act(() => edit.click());
    expect(document.activeElement).toBe(edit);
    expect(host.querySelectorAll("li form")).toHaveLength(1);
    const form = row.querySelector("form")!;
    const probe = form.querySelector<HTMLSelectElement>("select[name=probe_key]")!;
    expect(probe.value).toBe(PROBE_OPTIONS[1].key);
    probe.value = PROBE_OPTIONS[2].key;
    form.querySelector("textarea")!.value = "Draft";
    await act(() => edit.click());
    await act(() => details.click());
    await act(async () => root.render(await page()));
    await act(() => details.click());
    await act(() => edit.click());
    expect(row.querySelector("form")).toBe(form);

    save.mockResolvedValueOnce({ ok: false, error: "Try again" }).mockResolvedValueOnce({ ok: true });
    await act(async () => form.requestSubmit());
    expect(form.querySelector("[role=alert]")?.textContent).toBe("Try again");
    expect(refresh).not.toHaveBeenCalled();
    await act(async () => form.requestSubmit());
    expect(save).toHaveBeenCalledTimes(2);
    for (const [data] of save.mock.calls) {
      expect(Object.fromEntries(data)).toMatchObject({
        record_id: "B", lot_number: "B", notes: "Draft", probe_key: PROBE_OPTIONS[2].key,
      });
    }
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(form.querySelector("[role=status]")?.textContent).toBe("Record saved.");
  });

  it("keeps the server-rendered form and early input even if Edit is closed again before hydration", async () => {
    const tree = await page();
    host.innerHTML = renderToString(tree);
    const row = host.querySelector("li")!;
    const [details, edit] = row.querySelectorAll("details");
    details.open = edit.open = true;
    const lot = row.querySelector<HTMLInputElement>("input[name=lot_number]")!;
    lot.value = "Early draft";
    edit.open = details.open = false;
    const onRecoverableError = vi.fn();
    await act(() => { root = hydrateRoot(host, tree, { onRecoverableError }); });
    expect(onRecoverableError).not.toHaveBeenCalled();
    expect(row.querySelector("input[name=lot_number]")).toBe(lot);
    expect(lot.value).toBe("Early draft");
    expect(host.querySelectorAll("li form")).toHaveLength(2);
  });
});
