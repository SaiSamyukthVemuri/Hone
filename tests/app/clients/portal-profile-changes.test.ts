import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const query = vi.hoisted(() => ({ select: vi.fn(), result: { data: null as unknown, error: null as unknown } }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    const chain = {
      from: () => chain, select: (cols: string) => { query.select(cols); return chain; },
      eq: () => chain, gte: () => chain, order: () => chain,
      limit: () => Promise.resolve(query.result),
      maybeSingle: () => Promise.resolve({ data: { timezone: "America/Vancouver" }, error: null }),
    };
    return chain;
  },
}));

import { ClientPortalChanges, describeChangedFields } from "@/app/(app)/clients/[id]/_profile/ClientPortalChanges";

beforeEach(() => { query.select.mockClear(); query.result = { data: null, error: null }; });

describe("staff notice of a client's portal profile edit", () => {
  it("names the changed fields in plain words", () => {
    expect(describeChangedFields(["address"])).toBe("address");
    expect(describeChangedFields(["address", "emergency_contact_phone", "preferred_name"]))
      .toBe("address, emergency contact phone and preferred name");
    expect(describeChangedFields(["unknown"])).toBe("");
  });

  it("reads field names and dates only, never a client value", async () => {
    query.result = { data: [{ id: "1", studio_id: "s", fields: ["address", "pronouns"], changed_at: "2026-12-12T03:00:00Z" }], error: null };
    const html = renderToStaticMarkup((await ClientPortalChanges({ clientId: "c" }))!);
    expect(html).toContain("The client updated their address and pronouns in the portal on Dec 11, 2026.");
    expect(query.select).toHaveBeenCalledWith("id, studio_id, fields, changed_at");
  });

  it("shows nothing when there is no change or the audit table is not there yet", async () => {
    expect(await ClientPortalChanges({ clientId: "c" })).toBeNull();
    query.result = { data: null, error: { code: "PGRST205", message: "missing" } };
    expect(await ClientPortalChanges({ clientId: "c" })).toBeNull();
  });
});
