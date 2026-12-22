import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";

const query = vi.hoisted(() => ({ select: vi.fn(), eq: vi.fn(), result: { data: null as unknown, error: null as unknown } }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    const chain = {
      from: () => chain, select: (cols: string) => { query.select(cols); return chain; },
      eq: (field: string, value: string) => { query.eq(field, value); return chain; }, gte: () => chain, order: () => chain,
      limit: () => Promise.resolve(query.result),
    };
    return chain;
  },
}));

import { renderClientPortalChanges, describeChangedFields } from "@/app/(app)/clients/[id]/_profile/ClientPortalChanges";
import { ClientInformationPanel } from "@/app/(app)/clients/[id]/_profile/ClientInformationPanel";

const scope = { studioId: "s", clientId: "c", timeZone: "America/Vancouver" };
beforeEach(() => { query.select.mockClear(); query.eq.mockClear(); query.result = { data: null, error: null }; });

describe("staff notice of a client's portal profile edit", () => {
  it("renders the overview panel after loading the notice without suspending", async () => {
    query.result = { data: [{ id: "1", fields: ["address"], changed_at: "2026-12-12T03:00:00Z" }], error: null };
    const panel = createElement(ClientInformationPanel, {
      clientId: "c", email: null, phone: null, address: null, pronouns: null, birthday: null,
      emergencyContactName: null, emergencyContactPhone: null, portalChanges: await renderClientPortalChanges(scope),
    });
    const html = renderToStaticMarkup(panel);
    expect(html).toContain("Client information");
    expect(html).toContain("The client updated their address in the portal on Dec 11, 2026.");
  });
  it("names the changed fields in plain words", () => {
    expect(describeChangedFields(["address"])).toBe("address");
    expect(describeChangedFields(["address", "emergency_contact_phone", "preferred_name"]))
      .toBe("address, emergency contact phone and preferred name");
    expect(describeChangedFields(["unknown"])).toBe("");
  });

  it("reads field names and dates only, never a client value", async () => {
    query.result = { data: [{ id: "1", fields: ["address", "pronouns"], changed_at: "2026-12-12T03:00:00Z" }], error: null };
    const html = renderToStaticMarkup((await renderClientPortalChanges(scope))!);
    expect(html).toContain("The client updated their address and pronouns in the portal on Dec 11, 2026.");
    expect(query.select).toHaveBeenCalledExactlyOnceWith("id, fields, changed_at");
    expect(query.eq.mock.calls).toEqual([["studio_id", "s"], ["client_id", "c"]]);
  });

  it("shows nothing when there is no change or the audit table is not there yet", async () => {
    expect(await renderClientPortalChanges(scope)).toBeNull();
    query.result = { data: null, error: { code: "PGRST205", message: "missing" } };
    expect(await renderClientPortalChanges(scope)).toBeNull();
  });
});
