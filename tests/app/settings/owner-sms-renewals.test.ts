// @vitest-environment jsdom
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TextConsentRequestCard } from "@/app/(app)/clients/[id]/TextConsentRequestCard";
import { requestSmsConsentFormAction } from "@/app/(app)/clients/[id]/sms-consent-request-actions";
import { OwnerSmsRenewals } from "@/app/(app)/settings/integrations/text-messaging/OwnerSmsRenewals";
import { readOwnerSmsRenewals } from "@/app/(app)/settings/integrations/text-messaging/renewal-actions";

const f = vi.hoisted(() => ({ identity: vi.fn(), rpc: vi.fn(), names: vi.fn(), select: vi.fn(), eq: vi.fn(), is: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: f.identity }));
vi.mock("@/app/(app)/clients/[id]/sms-consent-request-actions", () => ({ requestSmsConsentFormAction: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc: f.rpc,
    from(table: string) {
      if (table !== "clients") throw Error("Unexpected table");
      const q = {
        select: (fields: string) => { f.select(fields); return q; },
        eq: (field: string, value: string) => { f.eq(field, value); return q; },
        is: (field: string, value: null) => { f.is(field, value); return q; },
        in: f.names,
      };
      return q;
    },
  }),
}));
vi.mock("@/components/pending-link", () => ({
  PendingLink: ({ children, href }: { children: ReactNode; href: string }) => createElement("a", { href }, children),
}));

const id = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const studio = { id: id(100) };
const practitioner = { role: "owner", user_id: id(101), active: true };
const row = (n: number, status = "needed") => ({ client_id: id(n), status, has_email: n !== 1 });
const result = (data: unknown[]) => ({ data, error: null });

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLElement;
let root: Root;
beforeEach(() => {
  vi.resetAllMocks();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  f.identity.mockResolvedValue({ studio, practitioner });
  f.rpc.mockResolvedValue(result([row(1), row(2, "current"), row(3, "renewed"), row(4, "unavailable")]));
  f.names.mockImplementation(async (_column: string, ids: string[]) => result(ids.map((id) => ({
    id, name: "Example", preferred_name: `Example ${Number(id.slice(-3))}`, email: "private@harness.local",
  })).reverse()));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

async function togglePanel() {
  const panel = host.querySelector("details")!;
  await act(async () => {
    const toggled = new Promise((resolve) => panel.addEventListener("toggle", resolve, { once: true }));
    panel.querySelector("summary")!.click();
    await toggled;
  });
}

it("reads only after the owner asks, scopes the names, links the right client, and refreshes on reopen", async () => {
  act(() => root.render(createElement(OwnerSmsRenewals, { studioId: studio.id })));
  expect(f.rpc).not.toHaveBeenCalled();
  expect(host.textContent).not.toContain("Select a client");
  await togglePanel();
  expect(f.rpc).toHaveBeenCalledExactlyOnceWith("owner_sms_renewals", { p_studio_id: studio.id, p_after: null, p_limit: 51 });
  expect(f.select).toHaveBeenCalledWith("id,name,preferred_name");
  expect(f.eq).toHaveBeenCalledWith("studio_id", studio.id);
  expect(f.is).toHaveBeenCalledWith("archived_at", null);
  const items = [...host.querySelectorAll("li")];
  expect(items.map((item) => item.dataset.renewalStatus)).toEqual(["needed", "current", "renewed", "unavailable"]);
  expect(items[0].textContent).toContain("Example 1");
  expect(items[0].textContent).toContain("No email on file");
  expect(items[0].querySelector("a")?.getAttribute("href")).toBe(`/clients/${id(1)}?tab=messages#text-consent`);
  expect(host.textContent).toContain("Select a client to check whether you can request a renewal in Messages.");
  expect(items[3].querySelector("a")?.getAttribute("href")).toBe(`/clients/${id(4)}?tab=messages#text-consent`);
  expect(items[2].textContent).toContain("Renewed");
  expect(host.innerHTML).not.toContain("private@");
  await togglePanel();
  expect(host.querySelector("li")).toBeNull();
  f.identity.mockResolvedValue({ studio: { id: id(102) }, practitioner });
  await togglePanel();
  expect(host.querySelector('[role="alert"]')).not.toBeNull();
  expect(host.textContent).not.toContain("Example 1");
  expect(host.textContent).not.toContain("Select a client");
  expect(f.rpc).toHaveBeenCalledTimes(1);
});

it("gives no renewal instruction when no agreements can be selected", async () => {
  f.rpc.mockResolvedValueOnce(result([]));
  act(() => root.render(createElement(OwnerSmsRenewals, { studioId: studio.id })));
  await togglePanel();
  expect(host.textContent).toContain("No agreements to show.");
  expect(host.textContent).not.toContain("Select a client");
  expect(host.querySelector("li")).toBeNull();
});

it("shows only neutral guidance at an unavailable agreement link and removes it on navigation", () => {
  const previous = window.location.href;
  const clientId = id(4);
  const path = `/clients/${clientId}?tab=messages`;
  const render = (clientHasEmail: boolean) => act(() => root.render(createElement(TextConsentRequestCard, {
    state: null, clientId, clientHasEmail,
  })));
  const navigate = (fragment: string, event: "hashchange" | "popstate") => act(() => {
    window.history.replaceState(null, "", path + fragment);
    window.dispatchEvent(new Event(event));
  });
  try {
    window.history.replaceState(null, "", path);
    render(true);
    expect(host.innerHTML).toBe("");
    navigate("#text-consent", "hashchange");
    const message = host.querySelector("#text-consent");
    expect(message?.textContent).toBe("A request for appointment text consent isn’t available here. Check email settings separately.");
    expect(document.activeElement).toBe(message);
    expect(host.querySelector("button, form, input, a, [data-testid='text-consent-request']")).toBeNull();
    expect(host.innerHTML).not.toContain(clientId);
    const guidance = host.innerHTML;
    navigate("#other", "popstate");
    expect(host.innerHTML).toBe("");
    act(() => root.render(null));
    window.history.replaceState(null, "", path + "#text-consent");
    render(false);
    expect(host.innerHTML).toBe(guidance);
    expect(requestSmsConsentFormAction).not.toHaveBeenCalled();
    expect(f.rpc).not.toHaveBeenCalled();
  } finally {
    window.history.replaceState(null, "", previous);
  }
});

it("keeps the lookahead private, preserves the first row of the next page, and allows paging back", async () => {
  const first = Array.from({ length: 51 }, (_, n) => row(n + 1));
  f.rpc.mockResolvedValueOnce(result(first)).mockResolvedValueOnce(result([row(51)])).mockResolvedValueOnce(result(first));
  act(() => root.render(createElement(OwnerSmsRenewals, { studioId: studio.id })));
  await togglePanel();
  expect(host.querySelectorAll("li")).toHaveLength(50);
  expect(f.names).toHaveBeenCalledWith("id", first.slice(0, 50).map((client) => client.client_id));
  expect(host.textContent).not.toContain("Example 51");
  expect(host.querySelector("button")?.textContent).toBe("Next page");
  await act(async () => host.querySelector("button")!.click());
  expect(f.rpc).toHaveBeenLastCalledWith("owner_sms_renewals", { p_studio_id: studio.id, p_after: id(50), p_limit: 51 });
  expect(host.querySelectorAll("li")).toHaveLength(1);
  expect(host.textContent).toContain("Example 51");
  expect(host.querySelector("button")?.textContent).toBe("Previous page");
  await act(async () => host.querySelector("button")!.click());
  expect(f.rpc).toHaveBeenLastCalledWith("owner_sms_renewals", expect.objectContaining({ p_after: null }));
  expect(host.querySelectorAll("li")).toHaveLength(50);
});

it("refuses inactive, unnamed and non-owner participants, stale studios and malformed cursors before any data read", async () => {
  for (const change of [{ active: false }, { user_id: null }, { role: "practitioner" }, { role: "receptionist" }]) {
    f.identity.mockResolvedValueOnce({ studio, practitioner: { ...practitioner, ...change } });
    expect(await readOwnerSmsRenewals(studio.id, null)).toBeNull();
  }
  expect(await readOwnerSmsRenewals(id(102), null)).toBeNull();
  expect(await readOwnerSmsRenewals(studio.id, "invalid")).toBeNull();
  expect(f.rpc).not.toHaveBeenCalled();
  expect(f.names).not.toHaveBeenCalled();
});

it("shows a real empty result separately from missing, repeated, out-of-order or incomplete results", async () => {
  f.rpc.mockResolvedValueOnce(result([]));
  expect(await readOwnerSmsRenewals(studio.id, null)).toEqual({ clients: [], next: null });
  for (const data of [[row(1), row(1)], [row(3), row(2)], [row(1, "other")], [{ ...row(1), has_email: null }]]) {
    f.rpc.mockResolvedValueOnce(result(data));
    expect(await readOwnerSmsRenewals(studio.id, null)).toBeNull();
  }
  f.rpc.mockResolvedValueOnce({ data: [], error: { message: "private" } });
  expect(await readOwnerSmsRenewals(studio.id, null)).toBeNull();
  expect(await readOwnerSmsRenewals(studio.id, id(1))).toBeNull();
  expect(f.names).not.toHaveBeenCalled();
  f.names.mockResolvedValueOnce(result([])).mockRejectedValueOnce(Error("private"));
  expect(await readOwnerSmsRenewals(studio.id, null)).toBeNull();
  expect(await readOwnerSmsRenewals(studio.id, null)).toBeNull();
});
