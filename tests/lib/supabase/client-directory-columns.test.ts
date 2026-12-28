import { beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import type { Client } from "@/lib/types/database";
const selects = vi.hoisted(() => [] as string[]);
const pages = vi.hoisted(() => ({ served: 0 }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: () => {
      const query = {
        select: (columns: string) => { selects.push(columns); return query; },
        eq: () => query,
        gt: () => query,
        is: () => query,
        not: () => query,
        order: () => query,
        range: () => query,
        then: (resolve: (value: unknown) => unknown) => {
          const data = pages.served++ === 0 ? [{ id: "c1", name: "A", archived_at: "2026-10-20T10:00:00Z" }] : [];
          return Promise.resolve({ data, error: null }).then(resolve);
        },
      };
      return query;
    },
  }),
}));
import {
  CLIENT_DIRECTORY_COLUMNS,
  type DirectoryClient,
  getArchivedClientsForStudio,
  getClientsForStudio,
} from "@/lib/supabase/queries";
beforeEach(() => { selects.length = 0; pages.served = 0; });
describe("DAT-001 the client directory read names its columns", () => {
  it("pins the exact directory column list", () => {
    expect(CLIENT_DIRECTORY_COLUMNS).toBe("id, name, preferred_name, pronouns, email, phone, address, archived_at");
  });
  it.each([false, true])("selects only those columns on every page (archived=%s)", async (archived) => {
    const rows = await (archived ? getArchivedClientsForStudio("A") : getClientsForStudio("A"));
    expectTypeOf(rows).toEqualTypeOf<DirectoryClient[]>();
    expect(selects).toHaveLength(2);
    for (const columns of selects) expect(columns).toBe("id, name, preferred_name, pronouns, email, phone, address, archived_at");
  });
  it("limits every Quick Book page to the drawer fields", async () => {
    const rows = await getClientsForStudio("A", "calendar");
    const columns = "id, name, preferred_name, pronouns, email, phone";
    expect(selects).toEqual([columns, columns]);
    expectTypeOf(rows).toEqualTypeOf<
      Pick<Client, "id" | "name" | "preferred_name" | "pronouns" | "email" | "phone">[]
    >();
  });
  it("limits every procedure filter page to IDs and stored names", async () => {
    const rows = await getClientsForStudio("A", "procedures");
    expect(selects).toEqual(["id, name", "id, name"]);
    expectTypeOf(rows).toEqualTypeOf<Pick<Client, "id" | "name">[]>();
  });
});
