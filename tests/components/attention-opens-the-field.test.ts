// @vitest-environment jsdom
import { act, createElement as h, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

const stubs = vi.hoisted(() => async (orig: () => Promise<Record<string, unknown>>) =>
  Object.fromEntries(Object.keys(await orig()).map((k) => [k, vi.fn(async () => ({ ok: true }))])));
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/clients/c1/sessions/s1",
  notFound: () => { throw new Error("not found"); },
}));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions", (orig) => stubs(orig as never));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/block-actions", (orig) => stubs(orig as never));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/actions", (orig) => stubs(orig as never));
vi.mock("@/app/(app)/clients/[id]/actions", () => ({ updateClientAction: vi.fn(), unarchiveClientAction: vi.fn(), archiveClientAction: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/clients/archive-guard", async (orig) => ({ ...(await orig<object>()), upcomingVisitsBlockingArchive: async () => ({ ok: true, count: 0, next: [] }) }));
vi.mock("@/lib/clients/legal-identity", () => ({ readLegalIdentity: async () => ({ ok: false }) }));
vi.mock("@/lib/supabase/queries", () => ({
  requirePractitionerWithStudio: async () => ({ practitioner: { id: "p-me", role: "practitioner" }, studio: { id: "studio-a" } }),
  getClientRowById: async () => ({ id: "c1", name: "Sample Client", archived_at: null }),
}));

import EditClientPage from "@/app/(app)/clients/[id]/edit/page";
import { SessionBlocksView } from "@/app/(app)/clients/[id]/sessions/[sessionId]/session-blocks-view";
import { ChartingViewContext } from "@/components/charting-view-context";
import { LogLaserEntryForm } from "@/components/log-laser-entry-form";
import { RevealOnOpen } from "@/components/reveal-on-open";
import { SessionPerformerLine } from "@/components/session-performer-line";
import { CLIENT_DETAIL_FIELDS, visitDetailToReveal } from "@/lib/record-keeping/detail-gaps";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Element.prototype.scrollIntoView = vi.fn();

let root: Root | null = null;
let host: HTMLElement | null = null;
async function open(...children: ReactNode[]) {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root!.render(h("div", null, ...children)));
  return document.activeElement as HTMLElement;
}
afterEach(async () => {
  await act(async () => root?.unmount());
  host?.remove();
});

const visit = { id: "s1", modality: "electrolysis", performerId: "p-me" as string | null, areaCount: 0, readOnly: false };
const target = (raw: unknown, over: Partial<typeof visit> = {}) => visitDetailToReveal(raw, { ...visit, ...over });

describe("Complete client details opens the profile with the cursor in the missing field", () => {
  const page = (focus?: string) => EditClientPage({ params: Promise.resolve({ id: "c1" }), searchParams: Promise.resolve({ focus }) });

  it.each(CLIENT_DETAIL_FIELDS)("%s", async (field) => {
    const focused = await open(await page(field));
    expect(focused.id).toBe(`client-${field}`);
    expect(focused.closest("label")?.textContent?.toLowerCase()).toContain(field.replaceAll("_", " "));
  });

  it("without a field, or with an unknown one, the page opens as before", async () => {
    for (const focus of [undefined, "name\"]"]) {
      const focused = await open(await page(focus));
      expect(focused.id).toBe("");
      expect(focused.closest("label")?.textContent).toContain("Name");
      await act(async () => root!.unmount());
      host!.remove();
    }
  });
});

describe("the visit opens at the missing field", () => {
  it("the practitioner: the choice is open and has the cursor", async () => {
    const reveal = target("practitioner", { performerId: null })!;
    const line = h(SessionPerformerLine, {
      sessionId: "s1", clientId: "c1", practitioners: [{ id: "p-me", display_name: "Pat Sample", email: "pat@example.test" }],
      initialPerformerId: null, storedPerformerId: null, startEditing: true, updatePerformerAction: vi.fn(),
    } as never);
    const focused = await open(line, h(RevealOnOpen, { targetId: reveal.targetId }));
    expect(focused.tagName).toBe("SELECT");
    expect(document.querySelector(`label[for="${focused.id}"]`)?.textContent).toBe("Performed by");
  });

  it.each(["current", "new"] as const)("the treatment area, in the %s chart view", async (view) => {
    const blocks = h(SessionBlocksView as never, { sessionId: "s1", clientId: "c1", blocks: [], orphanEntries: [], startAdding: true } as never);
    const focused = await open(
      h(ChartingViewContext.Provider, { value: { view, setView: vi.fn(), notice: null } }, blocks),
      h(RevealOnOpen, { targetId: target("treatment_area")!.targetId }),
    );
    expect(focused.hasAttribute("data-area-choice")).toBe(true);
  });

  it("a visit opened any other way still starts on the closed form in the current view", async () => {
    await open(h(ChartingViewContext.Provider, { value: { view: "current", setView: vi.fn(), notice: null } },
      h(SessionBlocksView as never, { sessionId: "s1", clientId: "c1", blocks: [], orphanEntries: [] } as never)));
    expect(document.querySelector('[data-testid="add-settings-block-cta"]')).not.toBeNull();
    expect(document.querySelector("[data-area-choice]")).toBeNull();
  });

  it("the zone of a laser visit", async () => {
    const form = h(LogLaserEntryForm, { sessionId: "s1", clientId: "c1", lastEntry: null, treatmentCounts: {}, action: vi.fn() });
    const focused = await open(form, h(RevealOnOpen, { targetId: target("treatment_area", { modality: "laser" })!.targetId }));
    expect(focused.tagName).toBe("BUTTON");
    expect(focused.parentElement?.parentElement?.parentElement?.textContent).toContain("Zone");
  });

  it("an old link opens nothing once the field is filled in, or when the record is archived", () => {
    expect(target("practitioner")).toBeNull();
    expect(target("treatment_area", { areaCount: 1 })).toBeNull();
    expect(target("treatment_area", { readOnly: true })).toBeNull();
    expect(target("practitioner", { performerId: null, readOnly: true })).toBeNull();
    for (const raw of [undefined, "", "address", ["practitioner"]]) expect(target(raw, { performerId: null })).toBeNull();
  });

  it("the visit page hands the asked field to the parts that open it", () => {
    const page = readFileSync("app/(app)/clients/[id]/sessions/[sessionId]/page.tsx", "utf8");
    expect(page).toContain("visitDetailToReveal(query.focus, {");
    expect(page).toContain('startEditing={revealed?.field === "practitioner"}');
    expect(page).toContain('startAdding={revealed?.field === "treatment_area"}');
    expect(page).toContain("{revealed && <RevealOnOpen targetId={revealed.targetId} />}");
  });
});
